import {
  InvoiceStatus,
  PaymentStatus,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  paidSubscriptionWindows,
  paidWindowAt,
} from './paid-subscription-coverage.policy';

export interface SubscriptionActivationCycle {
  subscriptionId: string;
  invoiceId: string;
  paymentId: string;
  cycleNumber: number;
}

export function activationCycleReference(
  value: Prisma.JsonValue | undefined,
): SubscriptionActivationCycle | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { subscriptionId, invoiceId, paymentId, cycleNumber } = value;
  if (
    typeof subscriptionId !== 'string' ||
    !subscriptionId.trim() ||
    typeof invoiceId !== 'string' ||
    !invoiceId.trim() ||
    typeof paymentId !== 'string' ||
    !paymentId.trim() ||
    typeof cycleNumber !== 'number' ||
    !Number.isSafeInteger(cycleNumber) ||
    cycleNumber < 1
  )
    return null;
  return { subscriptionId, invoiceId, paymentId, cycleNumber };
}

/** Validate the event's own funded cycle, not merely another subscription that
 * happens to grant access. Reused immediately before dispatch as well. */
export async function fundedActivationCycle(
  client: PrismaService | Prisma.TransactionClient,
  userId: string,
  reference: SubscriptionActivationCycle,
  at = new Date(),
): Promise<{ startsAt: Date; currentAccess: boolean } | null> {
  const invoice = await client.invoice.findUnique({
    where: { id: reference.invoiceId },
    include: {
      subscription: {
        include: { plan: true, user: { select: { isActive: true } } },
      },
      payments: true,
    },
  });
  const periodEnd =
    invoice?.subscription.currentPeriodEnd ??
    invoice?.subscription.billingPeriodEnd;
  if (
    !invoice ||
    invoice.subscriptionId !== reference.subscriptionId ||
    invoice.cycleNumber !== reference.cycleNumber ||
    invoice.status !== InvoiceStatus.PAID ||
    invoice.subscription.userId !== userId ||
    invoice.subscription.status !== SubscriptionStatus.ACTIVE ||
    !invoice.subscription.plan.isActive ||
    !invoice.subscription.user.isActive ||
    !periodEnd ||
    periodEnd <= at ||
    (invoice.subscription.endedAt && invoice.subscription.endedAt <= at) ||
    !invoice.payments.some(
      (payment) =>
        payment.id === reference.paymentId &&
        payment.status === PaymentStatus.APPROVED,
    )
  )
    return null;
  const windows = await paidSubscriptionWindows(
    client,
    reference.subscriptionId,
    invoice.subscription.plan.billingIntervalCount,
  );
  const own = windows.find(
    (window) => window.invoiceId === reference.invoiceId && window.end > at,
  );
  if (!own) return null;
  return {
    startsAt: own.start,
    currentAccess: paidWindowAt(windows, at) !== undefined,
  };
}
