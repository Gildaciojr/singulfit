import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  SubscriptionStatus,
  PlanType,
  Prisma,
} from '@prisma/client';
import dayjs from 'dayjs';
import { SubscriptionAccessService } from './subscription-access.service';
import { AuditService } from '../observability/audit.service';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY,
} from '../observability/observability.constants';

import { lockCurrentCommercialOffer } from './commercial-plan.policy';
import {
  paidSubscriptionWindows,
  paidWindowAt,
} from './paid-subscription-coverage.policy';

type SubscriptionWithPlan = Prisma.SubscriptionGetPayload<{
  include: { plan: true };
}>;

export type SubscriptionCancellationMode = 'IMMEDIATE' | 'AT_PERIOD_END';

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly subscriptionAccessService: SubscriptionAccessService,
    private readonly auditService: AuditService,
  ) {}

  async createPendingSubscription(
    userId: string,
    planType: PlanType,
    expectedPlanId?: string,
  ) {
    return this.prisma.$transaction((transaction) =>
      this.createPendingSubscriptionInTransaction(
        transaction,
        userId,
        planType,
        expectedPlanId,
      ),
    );
  }

  async createPendingSubscriptionInTransaction(
    transaction: Prisma.TransactionClient,
    userId: string,
    planType: PlanType,
    expectedPlanId?: string,
  ) {
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'checkout-user:' + userId}))`;
    const existing = await transaction.subscription.findMany({
      where: {
        userId,
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.PAST_DUE,
            SubscriptionStatus.PENDING_PAYMENT,
            SubscriptionStatus.EXPIRED,
          ],
        },
      },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
    const contracted =
      existing.find(
        (subscription) =>
          subscription.status === SubscriptionStatus.ACTIVE ||
          subscription.status === SubscriptionStatus.PAST_DUE,
      ) ?? existing[0];
    if (contracted) {
      if (
        contracted.plan.type !== planType ||
        (expectedPlanId && contracted.planId !== expectedPlanId)
      )
        throw new ConflictException(
          'Alteração de plano exige contrato explicitamente autorizado',
        );
      return contracted;
    }
    const plan = await lockCurrentCommercialOffer(
      transaction,
      planType,
      expectedPlanId,
    );
    return transaction.subscription.create({
      data: {
        userId,
        planId: plan.id,
        status: SubscriptionStatus.PENDING_PAYMENT,
        amount: plan.price,
      },
    });
  }

  async activateSubscription(subscriptionId: string) {
    const subscription = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
    });

    if (!subscription) {
      throw new NotFoundException('Subscription não encontrada');
    }

    if (subscription.status === SubscriptionStatus.ACTIVE) {
      return subscription;
    }

    const now = dayjs();
    const nowDate = now.toDate();
    const periodEnd = now.add(1, 'month');

    return this.prisma.subscription.update({
      where: { id: subscriptionId },
      data: {
        status: SubscriptionStatus.ACTIVE,
        paidAt: nowDate,
        startedAt: nowDate,
        billingPeriodStart: nowDate,
        billingPeriodEnd: periodEnd.toDate(),
        currentPeriodStart: nowDate,
        currentPeriodEnd: periodEnd.toDate(),
        gracePeriodEnd: periodEnd
          .add(this.getGracePeriodDays(), 'day')
          .toDate(),
        version: {
          increment: 1,
        },
      },
    });
  }

  async activateForInvoiceInTransaction(
    transaction: Prisma.TransactionClient,
    input: {
      subscriptionId: string;
      invoiceId: string;
      approvedAt: Date;
      provider: PaymentProvider;
      providerPaymentId: string;
      paymentMethod: PaymentMethod;
    },
  ) {
    const subscription = await transaction.subscription.findUnique({
      where: {
        id: input.subscriptionId,
      },
      include: {
        plan: true,
      },
    });

    if (!subscription) {
      throw new NotFoundException('Assinatura não encontrada');
    }

    const invoice = await transaction.invoice.findUnique({
      where: { id: input.invoiceId },
    });

    if (!invoice || invoice.subscriptionId !== subscription.id) {
      throw new ConflictException('A fatura não pertence à assinatura');
    }

    const alreadyApplied =
      subscription.status === SubscriptionStatus.ACTIVE &&
      subscription.currentPeriodEnd !== null &&
      subscription.currentPeriodEnd >= invoice.periodEnd;

    if (alreadyApplied) {
      return {
        subscription,
        changed: false,
        reactivated: false,
        cycleNumber: invoice.cycleNumber,
      };
    }

    const activatableStatuses: SubscriptionStatus[] = [
      SubscriptionStatus.PENDING_PAYMENT,
      SubscriptionStatus.ACTIVE,
      SubscriptionStatus.PAST_DUE,
      SubscriptionStatus.EXPIRED,
      SubscriptionStatus.CANCELED,
    ];
    if (!activatableStatuses.includes(subscription.status)) {
      throw new ConflictException(
        'A assinatura não está disponível para ativação',
      );
    }

    const reactivated =
      subscription.status === SubscriptionStatus.EXPIRED ||
      subscription.status === SubscriptionStatus.CANCELED;
    const invoicePeriodIsCurrent = invoice.periodEnd > input.approvedAt;
    const periodStart = invoicePeriodIsCurrent
      ? dayjs(invoice.periodStart)
      : dayjs(input.approvedAt);
    const periodEnd = invoicePeriodIsCurrent
      ? dayjs(invoice.periodEnd)
      : periodStart.add(subscription.plan.billingIntervalCount, 'month');
    const gracePeriodEnd = periodEnd.add(this.getGracePeriodDays(), 'day');
    const prepaid =
      subscription.status === SubscriptionStatus.ACTIVE &&
      subscription.currentPeriodStart !== null &&
      subscription.currentPeriodStart <= input.approvedAt &&
      subscription.currentPeriodEnd !== null &&
      subscription.currentPeriodEnd > input.approvedAt &&
      periodStart.toDate() > input.approvedAt;
    const activatedSubscription = await transaction.subscription.update({
      where: {
        id: input.subscriptionId,
      },
      data: {
        activationInvoiceId:
          subscription.activationInvoiceId ?? input.invoiceId,
        status: SubscriptionStatus.ACTIVE,
        provider: input.provider,
        externalPaymentId: input.providerPaymentId,
        paymentMethod: input.paymentMethod,
        paidAt: input.approvedAt,
        startedAt: subscription.startedAt ?? input.approvedAt,
        billingPeriodStart: periodStart.toDate(),
        billingPeriodEnd: periodEnd.toDate(),
        currentPeriodStart: prepaid
          ? subscription.currentPeriodStart
          : periodStart.toDate(),
        currentPeriodEnd: periodEnd.toDate(),
        gracePeriodEnd: gracePeriodEnd.toDate(),
        cancelAtPeriodEnd: false,
        canceledAt: null,
        endedAt: null,
        version: {
          increment: 1,
        },
      },
      include: {
        plan: true,
      },
    });

    return {
      subscription: activatedSubscription,
      changed: true,
      reactivated,
      cycleNumber: invoice.cycleNumber,
    };
  }

  async reconcileRefundedInvoiceInTransaction(
    transaction: Prisma.TransactionClient,
    input: {
      subscriptionId: string;
      invoiceId: string;
      paymentId: string;
      providerPaymentId: string;
      refundedAt: Date;
      provider?: PaymentProvider;
      amountSummary: {
        totalInCents: number;
        paidInCents: number;
        refundedInCents: number;
      };
    },
  ): Promise<{ changed: boolean }> {
    const subscription = await transaction.subscription.findUnique({
      where: { id: input.subscriptionId },
      include: { plan: true },
    });
    const payment = await transaction.payment.findUnique({
      where: { id: input.paymentId },
      include: { invoice: true },
    });
    const amounts = input.amountSummary;
    if (
      !subscription ||
      !payment ||
      payment.invoiceId !== input.invoiceId ||
      payment.invoice.subscriptionId !== subscription.id ||
      payment.status !== PaymentStatus.REFUNDED ||
      payment.provider !== (input.provider ?? PaymentProvider.PAGBANK) ||
      payment.providerPaymentId !== input.providerPaymentId ||
      !Number.isFinite(input.refundedAt.getTime()) ||
      !Number.isSafeInteger(amounts.totalInCents) ||
      amounts.totalInCents <= 0 ||
      amounts.totalInCents !== amounts.paidInCents ||
      amounts.totalInCents !== amounts.refundedInCents ||
      amounts.totalInCents !== payment.amount.mul(100).toNumber()
    ) {
      throw new ConflictException(
        'Estorno integral não corresponde ao pagamento e ciclo da assinatura',
      );
    }
    const windows = (
      await paidSubscriptionWindows(
        transaction,
        subscription.id,
        subscription.plan.billingIntervalCount,
      )
    ).filter((window) => window.end > input.refundedAt);
    // A refund can arrive before the approval webhook. Its payment ledger is
    // authoritative, but a never-activated subscription has no access to revoke.
    if (!subscription.activationInvoiceId && windows.length === 0) {
      return { changed: false };
    }
    const current = paidWindowAt(windows, input.refundedAt);
    const next = windows
      .filter((window) => window.start > input.refundedAt)
      .sort((left, right) => left.start.getTime() - right.start.getTime())[0];
    const first = current ?? next;
    const lastEnd = windows.length
      ? windows.reduce(
          (end, window) => (window.end > end ? window.end : end),
          windows[0].end,
        )
      : new Date(
          Math.min(
            subscription.currentPeriodEnd?.getTime() ??
              input.refundedAt.getTime(),
            input.refundedAt.getTime(),
          ),
        );
    const status =
      subscription.status === SubscriptionStatus.ACTIVE && !first
        ? SubscriptionStatus.EXPIRED
        : subscription.status;
    const start =
      first?.start ??
      (subscription.currentPeriodStart &&
      subscription.currentPeriodStart < lastEnd
        ? subscription.currentPeriodStart
        : null);
    const endedAt =
      status === SubscriptionStatus.EXPIRED
        ? (subscription.endedAt ?? lastEnd)
        : subscription.endedAt;
    const changed =
      status !== subscription.status ||
      subscription.currentPeriodStart?.getTime() !== start?.getTime() ||
      subscription.currentPeriodEnd?.getTime() !== lastEnd.getTime() ||
      subscription.endedAt?.getTime() !== endedAt?.getTime();
    if (!changed) return { changed: false };
    await transaction.subscription.update({
      where: { id: subscription.id, version: subscription.version },
      data: {
        status,
        currentPeriodStart: start,
        currentPeriodEnd: lastEnd,
        billingPeriodStart: start,
        billingPeriodEnd: lastEnd,
        gracePeriodEnd: dayjs(lastEnd)
          .add(this.getGracePeriodDays(), 'day')
          .toDate(),
        endedAt,
        version: { increment: 1 },
      },
    });
    await this.auditService.recordInTransaction(transaction, {
      userId: subscription.userId,
      action: 'SUBSCRIPTION_REFUND_RECONCILED',
      entityType: 'SUBSCRIPTION',
      entityId: subscription.id,
      metadata: {
        invoiceId: input.invoiceId,
        paymentId: input.paymentId,
        remainingPaidCycles: windows.length,
        accessCoveredAtRefund: current !== undefined,
        status,
      },
    });
    return { changed: true };
  }

  async cancelForUser(
    userId: string,
    mode: SubscriptionCancellationMode,
    at = new Date(),
  ) {
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        userId,
        status: {
          in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE],
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    if (!subscription) {
      throw new NotFoundException('Assinatura ativa não encontrada');
    }

    return this.cancelSubscription(subscription.id, mode, at);
  }

  async cancelSubscription(
    subscriptionId: string,
    mode: SubscriptionCancellationMode,
    at = new Date(),
  ) {
    return this.prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`
        WITH advisory_lock AS (
          SELECT pg_advisory_xact_lock(hashtext(${`subscription-cancel:${subscriptionId}`}))
        )
        SELECT true AS "locked"
        FROM advisory_lock
      `;
      const subscription = await transaction.subscription.findUnique({
        where: { id: subscriptionId },
      });

      if (!subscription) {
        throw new NotFoundException('Assinatura não encontrada');
      }

      if (
        subscription.status === SubscriptionStatus.CANCELED ||
        subscription.status === SubscriptionStatus.EXPIRED ||
        (mode === 'AT_PERIOD_END' && subscription.cancelAtPeriodEnd)
      ) {
        return subscription;
      }

      const updated = await transaction.subscription.update({
        where: { id: subscription.id },
        data:
          mode === 'AT_PERIOD_END'
            ? {
                cancelAtPeriodEnd: true,
                canceledAt: at,
                version: { increment: 1 },
              }
            : {
                status: SubscriptionStatus.CANCELED,
                cancelAtPeriodEnd: false,
                canceledAt: at,
                endedAt: at,
                version: { increment: 1 },
              },
      });
      await this.auditService.recordInTransaction(transaction, {
        userId: subscription.userId,
        action:
          mode === 'AT_PERIOD_END'
            ? AUDIT_ACTION.SUBSCRIPTION_CANCELLATION_SCHEDULED
            : AUDIT_ACTION.SUBSCRIPTION_CANCELED,
        entityType: AUDIT_ENTITY.SUBSCRIPTION,
        entityId: subscription.id,
        metadata: { mode, effectiveAt: at.toISOString() },
      });

      return updated;
    });
  }

  async getActiveSubscription(
    userId: string,
  ): Promise<SubscriptionWithPlan | null> {
    return this.prisma.subscription.findFirst({
      where: {
        userId,
        status: SubscriptionStatus.ACTIVE,
      },
      include: {
        plan: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async getMessagingSubscription(userId: string) {
    const trackableStatuses = [
      SubscriptionStatus.ACTIVE,
      SubscriptionStatus.PAST_DUE,
      SubscriptionStatus.EXPIRED,
    ];

    for (const status of trackableStatuses) {
      const subscription = await this.prisma.subscription.findFirst({
        where: {
          userId,
          status,
        },
        include: {
          plan: true,
        },
        orderBy: {
          updatedAt: 'desc',
        },
      });

      if (subscription) {
        return subscription;
      }
    }

    return null;
  }

  async getProfileSubscription(userId: string) {
    return this.subscriptionAccessService.requireAccess(userId);
  }

  async checkUserAccess(userId: string) {
    try {
      const subscription =
        await this.subscriptionAccessService.requireAccess(userId);

      return {
        hasAccess: true,
        plan: subscription.plan,
      };
    } catch (error: unknown) {
      if (!(error instanceof ForbiddenException)) {
        throw error;
      }

      return {
        hasAccess: false,
        reason: 'NO_ACTIVE_SUBSCRIPTION' as const,
      };
    }
  }

  private getGracePeriodDays(): number {
    const configuredValue = this.configService.get<string>(
      'SUBSCRIPTION_GRACE_PERIOD_DAYS',
      '3',
    );
    const days = Number.parseInt(configuredValue, 10);

    if (!Number.isInteger(days) || days < 0 || days > 30) {
      throw new ServiceUnavailableException(
        'SUBSCRIPTION_GRACE_PERIOD_DAYS possui valor inválido',
      );
    }

    return days;
  }
}
