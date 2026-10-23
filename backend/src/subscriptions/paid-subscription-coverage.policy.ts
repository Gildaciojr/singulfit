import dayjs from 'dayjs';
import { InvoiceStatus, PaymentStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

export interface PaidSubscriptionWindow {
  readonly invoiceId: string;
  readonly cycleNumber: number;
  readonly start: Date;
  readonly end: Date;
}

/** Invoice windows determine paid coverage; the subscription end can include
 * prepaid future cycles and must not be used as a single quota window. */
export async function paidSubscriptionWindows(
  client: PrismaService | Prisma.TransactionClient,
  subscriptionId: string,
  billingIntervalCount: number,
): Promise<readonly PaidSubscriptionWindow[]> {
  const invoices = await client.invoice.findMany({
    where: {
      subscriptionId,
      status: InvoiceStatus.PAID,
      payments: { some: { status: PaymentStatus.APPROVED } },
    },
    select: {
      id: true,
      cycleNumber: true,
      periodStart: true,
      periodEnd: true,
      paidAt: true,
    },
    orderBy: { cycleNumber: 'desc' },
  });
  return invoices.flatMap((invoice) => {
    if (!invoice.paidAt) return [];
    // Keep the same late-payment rule used by invoice activation.
    const late = invoice.periodEnd <= invoice.paidAt;
    const start = late ? invoice.paidAt : invoice.periodStart;
    const end = late
      ? dayjs(start).add(billingIntervalCount, 'month').toDate()
      : invoice.periodEnd;
    return end > start
      ? [
          {
            invoiceId: invoice.id,
            cycleNumber: invoice.cycleNumber,
            start,
            end,
          },
        ]
      : [];
  });
}

export function paidWindowAt(
  windows: readonly PaidSubscriptionWindow[],
  at: Date,
): PaidSubscriptionWindow | undefined {
  return windows.find((window) => window.start <= at && at < window.end);
}
