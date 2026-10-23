import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { SubscriptionAccessService } from './subscription-access.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import {
  paidSubscriptionWindows,
  paidWindowAt,
} from './paid-subscription-coverage.policy';

const date = (value: string) => new Date(`${value}T12:00:00Z`);
const invoices = [
  {
    id: 'future-cycle',
    cycleNumber: 2,
    periodStart: date('2026-11-01'),
    periodEnd: date('2026-12-01'),
    paidAt: date('2026-10-23'),
  },
  {
    id: 'current-cycle',
    cycleNumber: 1,
    periodStart: date('2026-10-01'),
    periodEnd: date('2026-11-01'),
    paidAt: date('2026-10-01'),
  },
];
function subject(remaining = invoices) {
  const prisma = {
    subscription: {
      findFirst: jest
        .fn()
        .mockResolvedValue({
          id: 'subscription',
          userId: 'owner',
          planId: 'plan',
          activationInvoiceId: 'current-cycle',
          status: 'ACTIVE',
          currentPeriodStart: date('2026-11-01'),
          currentPeriodEnd: date('2026-12-01'),
          billingPeriodEnd: date('2026-12-01'),
          endedAt: null,
          cancelAtPeriodEnd: false,
          plan: { isActive: true, type: 'BASIC', billingIntervalCount: 1 },
        }),
      updateMany: jest.fn(),
    },
    invoice: { findMany: jest.fn().mockResolvedValue(remaining) },
    planEntitlement: {
      findFirst: jest.fn().mockResolvedValue({ value: 2, unlimited: false }),
    },
  };
  const client = prisma as unknown as PrismaService;
  const access = new SubscriptionAccessService(client);
  return {
    prisma,
    access,
    entitlements: new EntitlementsService(client, access),
    client,
  };
}

describe('A4 paid cycles preserve current access and independent quotas', () => {
  it('uses the currently covered month after an early renewal, not the future start', async () => {
    const s = subject();
    const grant = await s.entitlements.resolveCommercialGrant(
      'owner',
      'WORKOUT_PLAN_GENERATION',
      date('2026-10-23'),
    );
    expect(grant.periodStart).toEqual(date('2026-10-01'));
    expect(grant.periodEnd).toEqual(date('2026-11-01'));
    expect(s.prisma.subscription.updateMany).not.toHaveBeenCalled();
    expect(s.prisma.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          subscriptionId: 'subscription',
          status: 'PAID',
          payments: { some: { status: 'APPROVED' } },
        },
      }),
    );
  });

  it('changes the quota window exactly when the next paid month begins', async () => {
    const s = subject();
    const grant = await s.entitlements.resolveCommercialGrant(
      'owner',
      'WORKOUT_PLAN_GENERATION',
      date('2026-11-01'),
    );
    expect(grant.periodStart).toEqual(date('2026-11-01'));
    expect(grant.periodEnd).toEqual(date('2026-12-01'));
  });

  it('denies a refunded current interval without canceling a different future paid cycle', async () => {
    const s = subject([invoices[0]]);
    await expect(
      s.access.requireAccess('owner', date('2026-10-23')),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(s.prisma.subscription.updateMany).not.toHaveBeenCalled();
    await expect(
      s.access.requireAccess('owner', date('2026-11-10')),
    ).resolves.toMatchObject({
      status: 'ACTIVE',
      currentPeriodStart: date('2026-11-01'),
    });
  });

  it('retains the activation rule for an invoice paid after its original interval ended', async () => {
    const s = subject([{ ...invoices[1], paidAt: date('2026-11-10') }]);
    const windows = await paidSubscriptionWindows(s.client, 'subscription', 1);
    expect(windows).toEqual([
      {
        invoiceId: 'current-cycle',
        cycleNumber: 1,
        start: date('2026-11-10'),
        end: date('2026-12-10'),
      },
    ]);
    expect(paidWindowAt(windows, date('2026-11-05'))).toBeUndefined();
  });

  it('keeps legacy subscriptions without an activation invoice on their historical access contract', async () => {
    const s = subject();
    const legacy = await s.prisma.subscription.findFirst();
    s.prisma.subscription.findFirst.mockResolvedValue({
      ...legacy,
      activationInvoiceId: null,
      currentPeriodStart: date('2026-10-01'),
    });
    await expect(
      s.access.requireAccess('owner', date('2026-10-23')),
    ).resolves.toMatchObject({
      currentPeriodStart: date('2026-10-01'),
      currentPeriodEnd: date('2026-12-01'),
    });
    expect(s.prisma.invoice.findMany).not.toHaveBeenCalled();
  });
});
