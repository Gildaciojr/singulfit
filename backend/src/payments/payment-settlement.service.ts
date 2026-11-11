import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { PaymentProvider, PaymentStatus, Prisma } from '@prisma/client';
import { BillingService } from '../billing/billing.service';
import { InvoicesService } from '../billing/invoices.service';
import { EventBusService } from '../event-bus/event-bus.service';
import { INTERNAL_EVENT } from '../event-bus/event-bus.constants';
import { AuditService } from '../observability/audit.service';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY,
} from '../observability/observability.constants';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type { CanonicalGatewayPayment } from './gateways/payment-gateway.interface';
import { PaymentsService } from './payments.service';

export type PaymentSettlementOutcome =
  | 'APPROVED'
  | 'ALREADY_PROCESSED'
  | 'PAYMENT_NOT_FOUND'
  | 'STATUS_UPDATED'
  | 'REFUNDED'
  | 'IGNORED_STATUS';

@Injectable()
export class PaymentSettlementService {
  private readonly logger = new Logger(PaymentSettlementService.name);
  private static readonly MAX_TRANSACTION_RETRIES = 3;

  constructor(
    private readonly prisma: PrismaService,
    private readonly billingService: BillingService,
    private readonly paymentsService: PaymentsService,
    private readonly invoicesService: InvoicesService,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly auditService: AuditService,
    private readonly eventBus: EventBusService,
  ) {}

  async settlePagBankPayment(
    canonicalPayment: CanonicalGatewayPayment,
  ): Promise<PaymentSettlementOutcome> {
    return this.settlePayment(canonicalPayment, PaymentProvider.PAGBANK);
  }

  async settleAsaasPayment(
    canonicalPayment: CanonicalGatewayPayment,
  ): Promise<PaymentSettlementOutcome> {
    return this.settlePayment(canonicalPayment, PaymentProvider.ASAAS);
  }

  private async settlePayment(
    canonicalPayment: CanonicalGatewayPayment,
    provider: PaymentProvider,
  ): Promise<PaymentSettlementOutcome> {
    const findPayment = () =>
      provider === PaymentProvider.ASAAS
        ? this.paymentsService.findAsaasPayment(canonicalPayment)
        : this.paymentsService.findPagBankPayment(canonicalPayment);
    const summary = canonicalPayment.amountSummary;
    if (
      summary &&
      (!Number.isSafeInteger(summary.totalInCents) ||
        !Number.isSafeInteger(summary.paidInCents) ||
        !Number.isSafeInteger(summary.refundedInCents) ||
        summary.totalInCents !== canonicalPayment.amountInCents ||
        summary.totalInCents <= 0 ||
        summary.paidInCents < 0 ||
        summary.paidInCents > summary.totalInCents ||
        summary.refundedInCents < 0 ||
        summary.refundedInCents > summary.paidInCents)
    ) {
      throw new BadGatewayException('Resumo canônico de valores inválido');
    }
    const refundProven = summary && summary.refundedInCents > 0;
    if (
      refundProven &&
      (!canonicalPayment.approvedAt ||
        summary.paidInCents !== summary.totalInCents)
    ) {
      throw new BadGatewayException(
        'Estorno sem prova canônica de pagamento integral',
      );
    }
    if (refundProven && summary.refundedInCents === summary.totalInCents) {
      const payment = await findPayment();
      if (!payment) return 'PAYMENT_NOT_FOUND';
      this.billingService.assertCanonicalSettlement(payment, canonicalPayment);
      return this.runSettlementTransaction(async (transaction) => {
        const refund = await this.paymentsService.recordRefundInTransaction(
          transaction,
          {
            paymentId: payment.id,
            amountSummary: summary,
            providerOrderId: canonicalPayment.providerOrderId,
            providerPaymentId: canonicalPayment.providerPaymentId,
            approvedAt: canonicalPayment.approvedAt as Date,
          },
        );
        const access =
          await this.subscriptionsService.reconcileRefundedInvoiceInTransaction(
            transaction,
            {
              subscriptionId: payment.invoice.subscriptionId,
              invoiceId: payment.invoiceId,
              paymentId: payment.id,
              providerPaymentId: canonicalPayment.providerPaymentId,
              refundedAt: new Date(),
              provider,
              amountSummary: summary,
            },
          );
        if (refund.changed) {
          await this.auditService.recordInTransaction(transaction, {
            userId: payment.invoice.subscription.userId,
            action: 'PAYMENT_REFUND_RECONCILED',
            entityType: AUDIT_ENTITY.PAYMENT,
            entityId: payment.id,
            metadata: { invoiceId: payment.invoiceId, ...summary, full: true },
          });
        }
        return refund.changed || access.changed
          ? 'REFUNDED'
          : 'ALREADY_PROCESSED';
      });
    }
    if (refundProven && canonicalPayment.status !== 'APPROVED') {
      throw new BadGatewayException(
        'Estorno parcial com status canônico contraditório',
      );
    }
    if (canonicalPayment.status !== 'APPROVED') {
      if (
        canonicalPayment.status === 'REJECTED' ||
        canonicalPayment.status === 'CANCELED'
      ) {
        const payment = await findPayment();
        if (!payment) return 'PAYMENT_NOT_FOUND';
        this.billingService.assertCanonicalSettlement(
          payment,
          canonicalPayment,
        );
        if (
          canonicalPayment.status === 'CANCELED' &&
          (payment.status === PaymentStatus.APPROVED ||
            canonicalPayment.approvedAt ||
            (summary?.paidInCents ?? 0) > 0) &&
          payment.status !== PaymentStatus.REFUNDED
        ) {
          throw new BadGatewayException(
            'Cancelamento de cobrança paga sem prova canônica do valor devolvido',
          );
        }
        const nextStatus =
          canonicalPayment.status === 'REJECTED'
            ? PaymentStatus.REJECTED
            : PaymentStatus.CANCELED;
        if (payment.status === nextStatus) return 'ALREADY_PROCESSED';
        const mutable: readonly PaymentStatus[] = [
          PaymentStatus.CREATED,
          PaymentStatus.PENDING,
          PaymentStatus.PROCESSING,
        ];
        if (!mutable.includes(payment.status)) return 'IGNORED_STATUS';
        await this.paymentsService.updateStatus(payment.id, {
          status: nextStatus,
          statusDetail: canonicalPayment.statusDetail,
          failedAt: new Date().toISOString(),
        });
        return 'STATUS_UPDATED';
      }
      return 'IGNORED_STATUS';
    }

    if (!canonicalPayment.approvedAt) {
      throw new BadGatewayException(
        'Pagamento aprovado sem data canônica de aprovação',
      );
    }

    const payment = await findPayment();

    if (!payment) {
      return 'PAYMENT_NOT_FOUND';
    }

    this.billingService.assertCanonicalSettlement(payment, canonicalPayment);
    if (refundProven && payment.status === PaymentStatus.REFUNDED)
      return 'ALREADY_PROCESSED';

    return this.runSettlementTransaction(async (transaction) => {
      const approval = await this.paymentsService.approveInTransaction(
        transaction,
        {
          paymentId: payment.id,
          providerOrderId: canonicalPayment.providerOrderId,
          providerPaymentId: canonicalPayment.providerPaymentId,
          approvedAt: canonicalPayment.approvedAt as Date,
          statusDetail: canonicalPayment.statusDetail,
          cardBrand: canonicalPayment.cardBrand,
          cardLastFour: canonicalPayment.cardLastFour,
        },
      );
      const invoicePayment = await this.invoicesService.markPaidInTransaction(
        transaction,
        payment.invoiceId,
        canonicalPayment.approvedAt as Date,
      );
      const refund = refundProven
        ? await this.paymentsService.recordRefundInTransaction(transaction, {
            paymentId: payment.id,
            amountSummary: summary,
            providerOrderId: canonicalPayment.providerOrderId,
            providerPaymentId: canonicalPayment.providerPaymentId,
            approvedAt: canonicalPayment.approvedAt as Date,
          })
        : null;
      if (refund?.changed) {
        await this.auditService.recordInTransaction(transaction, {
          userId: payment.invoice.subscription.userId,
          action: 'PAYMENT_REFUND_RECONCILED',
          entityType: AUDIT_ENTITY.PAYMENT,
          entityId: payment.id,
          metadata: { invoiceId: payment.invoiceId, ...summary, full: false },
        });
      }
      const activation = invoicePayment.changed
        ? await this.subscriptionsService.activateForInvoiceInTransaction(
            transaction,
            {
              subscriptionId: payment.invoice.subscriptionId,
              invoiceId: payment.invoiceId,
              approvedAt: canonicalPayment.approvedAt as Date,
              provider,
              providerPaymentId: canonicalPayment.providerPaymentId,
              paymentMethod: payment.method,
            },
          )
        : null;

      // B5/H3 (23/10): a timely provider approval may land after another
      // payment already paid this invoice (PIX expired locally, then card).
      // The customer paid twice: never absorb it silently.
      if (approval.changed && !invoicePayment.changed) {
        const otherApproved = await transaction.payment.count({
          where: {
            invoiceId: payment.invoiceId,
            status: PaymentStatus.APPROVED,
            id: { not: payment.id },
          },
        });
        if (otherApproved > 0) {
          await this.auditService.recordInTransaction(transaction, {
            userId: payment.invoice.subscription.userId,
            action: 'DUPLICATE_PAYMENT_REQUIRES_REFUND',
            entityType: AUDIT_ENTITY.PAYMENT,
            entityId: payment.id,
            metadata: {
              invoiceId: payment.invoiceId,
              provider,
              providerPaymentId: canonicalPayment.providerPaymentId,
              amount: payment.amount.toString(),
              currency: payment.currency,
              otherApprovedPayments: otherApproved,
            },
          });
          this.logger.error(
            `DUPLICATE_PAYMENT_REQUIRES_REFUND payment=${payment.id} invoice=${payment.invoiceId}`,
          );
        }
      }
      if (approval.changed) {
        await this.auditService.recordInTransaction(transaction, {
          userId: payment.invoice.subscription.userId,
          action: AUDIT_ACTION.PAYMENT_APPROVED,
          entityType: AUDIT_ENTITY.PAYMENT,
          entityId: payment.id,
          metadata: {
            invoiceId: payment.invoiceId,
            provider,
            providerPaymentId: canonicalPayment.providerPaymentId,
            amount: payment.amount.toString(),
            currency: payment.currency,
          },
        });
        await this.eventBus.publish(
          {
            eventType: INTERNAL_EVENT.PAYMENT_APPROVED,
            aggregateType: 'PAYMENT',
            aggregateId: payment.id,
            payload: {
              paymentId: payment.id,
              invoiceId: payment.invoiceId,
              userId: payment.invoice.subscription.userId,
              provider,
              providerPaymentId: canonicalPayment.providerPaymentId,
            },
          },
          transaction,
        );
      }

      if (activation?.changed) {
        await this.auditService.recordInTransaction(transaction, {
          userId: activation.subscription.userId,
          action: AUDIT_ACTION.SUBSCRIPTION_ACTIVATED,
          entityType: AUDIT_ENTITY.SUBSCRIPTION,
          entityId: activation.subscription.id,
          metadata: {
            invoiceId: payment.invoiceId,
            paymentId: payment.id,
            planId: activation.subscription.planId,
            provider,
            cycleNumber: activation.cycleNumber,
            reactivated: activation.reactivated,
          },
        });
        await this.eventBus.publish(
          {
            eventType: INTERNAL_EVENT.SUBSCRIPTION_ACTIVATED,
            aggregateType: 'SUBSCRIPTION_CYCLE',
            aggregateId: payment.invoiceId,
            payload: {
              subscriptionId: activation.subscription.id,
              invoiceId: payment.invoiceId,
              paymentId: payment.id,
              userId: activation.subscription.userId,
              planId: activation.subscription.planId,
              cycleNumber: activation.cycleNumber,
              reactivated: activation.reactivated,
            },
          },
          transaction,
        );
      }

      return approval.changed || invoicePayment.changed || activation?.changed
        ? 'APPROVED'
        : refund?.changed
          ? 'STATUS_UPDATED'
          : 'ALREADY_PROCESSED';
    });
  }

  private async runSettlementTransaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (
      let attempt = 1;
      attempt <= PaymentSettlementService.MAX_TRANSACTION_RETRIES;
      attempt += 1
    ) {
      try {
        return await this.prisma.$transaction(operation, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          maxWait: 5_000,
          timeout: 10_000,
        });
      } catch (error: unknown) {
        const shouldRetry =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034' &&
          attempt < PaymentSettlementService.MAX_TRANSACTION_RETRIES;

        if (!shouldRetry) {
          throw error;
        }
      }
    }

    throw new Error('Falha inesperada ao liquidar o pagamento');
  }
}
