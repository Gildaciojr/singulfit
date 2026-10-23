import { Injectable, NotFoundException } from '@nestjs/common';
import {
  InvoiceStatus,
  PaymentStatus,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  paidSubscriptionWindows,
  paidWindowAt,
} from '../subscriptions/paid-subscription-coverage.policy';
import {
  CheckoutInvoiceDto,
  CheckoutPaymentDto,
  CheckoutPlanDto,
  CheckoutStatus,
  CheckoutStatusResponseDto,
  CheckoutSubscriptionDto,
  CheckoutUserDto,
} from './dto/checkout-status-response.dto';

const checkoutSubscriptionInclude = {
  plan: true,
  invoices: {
    include: {
      payments: {
        orderBy: {
          createdAt: 'desc',
        },
        take: 1,
      },
    },
    orderBy: {
      cycleNumber: 'desc',
    },
    take: 1,
  },
} satisfies Prisma.SubscriptionInclude;

type CheckoutSubscriptionRecord = Prisma.SubscriptionGetPayload<{
  include: typeof checkoutSubscriptionInclude;
}>;

type CheckoutInvoiceRecord = CheckoutSubscriptionRecord['invoices'][number];
type CheckoutPaymentRecord = CheckoutInvoiceRecord['payments'][number];

const ACTIVE_PAYMENT_STATUSES = new Set<PaymentStatus>([
  PaymentStatus.CREATED,
  PaymentStatus.PENDING,
  PaymentStatus.PROCESSING,
]);

const FAILED_PAYMENT_STATUSES = new Set<PaymentStatus>([
  PaymentStatus.REJECTED,
  PaymentStatus.CANCELED,
]);

@Injectable()
export class CheckoutService {
  constructor(private readonly prisma: PrismaService) {}

  async getStatus(userId: string): Promise<CheckoutStatusResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        phoneE164: true,
      },
    });

    if (!user) {
      throw new NotFoundException('Usuário não encontrado');
    }

    let subscription = await this.findCheckoutSubscription(userId);
    const at = new Date();
    let coverageStatus: CheckoutStatus | undefined;
    if (
      subscription?.status === SubscriptionStatus.ACTIVE &&
      subscription.activationInvoiceId
    ) {
      const windows = await paidSubscriptionWindows(
        this.prisma,
        subscription.id,
        subscription.plan.billingIntervalCount,
      );
      const current = paidWindowAt(windows, at);
      if (current) {
        subscription = { ...subscription, currentPeriodStart: current.start };
      } else {
        const next = windows
          .filter((window) => window.start > at)
          .sort(
            (left, right) => left.start.getTime() - right.start.getTime(),
          )[0];
        coverageStatus = next
          ? CheckoutStatus.PAID_ACTIVATING
          : CheckoutStatus.EXPIRED;
        if (next)
          subscription = { ...subscription, currentPeriodStart: next.start };
      }
    }
    const invoice = subscription?.invoices[0] ?? null;
    const payment = invoice?.payments[0] ?? null;

    return {
      user: this.toUserDto(user),
      subscription: subscription ? this.toSubscriptionDto(subscription) : null,
      invoice: invoice ? this.toInvoiceDto(invoice) : null,
      payment: payment ? this.toPaymentDto(payment) : null,
      checkoutStatus:
        coverageStatus ??
        this.resolveCheckoutStatus(subscription, invoice, payment, at),
    };
  }

  private async findCheckoutSubscription(
    userId: string,
  ): Promise<CheckoutSubscriptionRecord | null> {
    const subscriptions = await this.prisma.subscription.findMany({
      where: {
        userId,
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.PENDING_PAYMENT,
            SubscriptionStatus.PAST_DUE,
            SubscriptionStatus.EXPIRED,
            SubscriptionStatus.CANCELED,
          ],
        },
      },
      include: checkoutSubscriptionInclude,
      orderBy: {
        updatedAt: 'desc',
      },
      take: 10,
    });

    return (
      subscriptions.sort((left, right) => {
        const priorityDelta =
          this.subscriptionPriority(left.status) -
          this.subscriptionPriority(right.status);

        if (priorityDelta !== 0) {
          return priorityDelta;
        }

        return right.updatedAt.getTime() - left.updatedAt.getTime();
      })[0] ?? null
    );
  }

  private resolveCheckoutStatus(
    subscription: CheckoutSubscriptionRecord | null,
    invoice: CheckoutInvoiceRecord | null,
    payment: CheckoutPaymentRecord | null,
    at: Date,
  ): CheckoutStatus {
    if (!subscription) {
      return CheckoutStatus.NO_PENDING_CHECKOUT;
    }

    if (invoice?.status === InvoiceStatus.OPEN && payment) {
      return this.resolvePendingPaymentStatus(invoice, payment, at);
    }

    switch (subscription.status) {
      case SubscriptionStatus.ACTIVE:
        {
          const periodEnd =
            subscription.currentPeriodEnd ?? subscription.billingPeriodEnd;
          if (!periodEnd) return CheckoutStatus.PAID_ACTIVATING;
          if (
            periodEnd <= at ||
            (subscription.endedAt && subscription.endedAt <= at)
          ) {
            return CheckoutStatus.EXPIRED;
          }
        }
        return CheckoutStatus.ACTIVE;
      case SubscriptionStatus.PAST_DUE:
        return CheckoutStatus.PAST_DUE;
      case SubscriptionStatus.EXPIRED:
        return CheckoutStatus.EXPIRED;
      case SubscriptionStatus.PENDING_PAYMENT:
        return this.resolvePendingPaymentStatus(invoice, payment, at);
      case SubscriptionStatus.CANCELED:
        return CheckoutStatus.EXPIRED;
    }
  }

  private resolvePendingPaymentStatus(
    invoice: CheckoutInvoiceRecord | null,
    payment: CheckoutPaymentRecord | null,
    at: Date,
  ): CheckoutStatus {
    if (
      invoice?.status === InvoiceStatus.PAID ||
      payment?.status === PaymentStatus.APPROVED
    ) {
      return CheckoutStatus.PAID_ACTIVATING;
    }

    if (
      payment?.status === PaymentStatus.EXPIRED ||
      (payment?.expiresAt &&
        payment.expiresAt <= at &&
        ACTIVE_PAYMENT_STATUSES.has(payment.status))
    ) {
      return CheckoutStatus.PAYMENT_EXPIRED;
    }

    if (
      (payment && FAILED_PAYMENT_STATUSES.has(payment.status)) ||
      invoice?.status === InvoiceStatus.VOID ||
      invoice?.status === InvoiceStatus.UNCOLLECTIBLE
    ) {
      return CheckoutStatus.PAYMENT_FAILED;
    }

    return CheckoutStatus.WAITING_PAYMENT;
  }

  private subscriptionPriority(status: SubscriptionStatus): number {
    const priority: Record<SubscriptionStatus, number> = {
      [SubscriptionStatus.ACTIVE]: 0,
      [SubscriptionStatus.PENDING_PAYMENT]: 1,
      [SubscriptionStatus.PAST_DUE]: 2,
      [SubscriptionStatus.EXPIRED]: 3,
      [SubscriptionStatus.CANCELED]: 4,
    };

    return priority[status];
  }

  private toUserDto(user: CheckoutUserDto): CheckoutUserDto {
    return user;
  }

  private toSubscriptionDto(
    subscription: CheckoutSubscriptionRecord,
  ): CheckoutSubscriptionDto {
    return {
      id: subscription.id,
      status: subscription.status,
      amount: subscription.amount.toFixed(2),
      plan: this.toPlanDto(subscription.plan),
      paidAt: this.toIso(subscription.paidAt),
      currentPeriodStart: this.toIso(subscription.currentPeriodStart),
      currentPeriodEnd: this.toIso(subscription.currentPeriodEnd),
      gracePeriodEnd: this.toIso(subscription.gracePeriodEnd),
      createdAt: subscription.createdAt.toISOString(),
      updatedAt: subscription.updatedAt.toISOString(),
    };
  }

  private toPlanDto(plan: CheckoutSubscriptionRecord['plan']): CheckoutPlanDto {
    return {
      id: plan.id,
      type: plan.type,
      name: plan.name,
      price: plan.price.toFixed(2),
      currency: plan.currency,
      imageLimit: plan.imageLimit,
      imageUnlimited: plan.imageUnlimited,
    };
  }

  private toInvoiceDto(invoice: CheckoutInvoiceRecord): CheckoutInvoiceDto {
    return {
      id: invoice.id,
      status: invoice.status,
      cycleNumber: invoice.cycleNumber,
      total: invoice.total.toFixed(2),
      currency: invoice.currency,
      dueAt: invoice.dueAt.toISOString(),
      paidAt: this.toIso(invoice.paidAt),
      periodStart: invoice.periodStart.toISOString(),
      periodEnd: invoice.periodEnd.toISOString(),
    };
  }

  private toPaymentDto(payment: CheckoutPaymentRecord): CheckoutPaymentDto {
    return {
      id: payment.id,
      idempotencyKey: payment.idempotencyKey,
      provider: payment.provider,
      method: payment.method,
      status: payment.status,
      amount: payment.amount.toFixed(2),
      currency: payment.currency,
      externalReference: payment.externalReference,
      providerOrderId: payment.providerOrderId,
      providerPaymentId: payment.providerPaymentId,
      qrCode: payment.pixQrCode,
      qrCodeImageUrl: payment.pixTicketUrl,
      expiresAt: this.toIso(payment.expiresAt),
      approvedAt: this.toIso(payment.approvedAt),
      failedAt: this.toIso(payment.failedAt),
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
    };
  }

  private toIso(value: Date | null): string | null {
    return value ? value.toISOString() : null;
  }
}
