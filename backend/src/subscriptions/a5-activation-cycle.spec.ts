import { PrismaService } from '../prisma/prisma.service';
import {
  fundedActivationCycle,
  activationCycleReference,
} from './subscription-activation-cycle.policy';
import { SubscriptionLifecycleService } from './subscription-lifecycle.service';
import { BillingService } from '../billing/billing.service';
import { AutomationService } from '../automation/automation.service';
import { SubscriptionAccessService } from './subscription-access.service';

const at = new Date('2026-10-24T12:00:00Z');
const cycle = {
  subscriptionId: 's',
  invoiceId: 'i',
  paymentId: 'p',
  cycleNumber: 2,
};
function setup() {
  const invoice = {
    subscriptionId: 's',
    cycleNumber: 2,
    status: 'PAID',
    subscription: {
      user: { isActive: true },
      currentPeriodEnd: new Date('2026-12-01T12:00:00Z'),
      userId: 'owner',
      status: 'ACTIVE',
      endedAt: null,
      plan: { isActive: true, billingIntervalCount: 1 },
    },
    payments: [{ id: 'p', status: 'APPROVED' }],
  };
  const window = {
    id: 'i',
    cycleNumber: 2,
    periodStart: new Date('2026-11-01T12:00:00Z'),
    periodEnd: new Date('2026-12-01T12:00:00Z'),
    paidAt: at,
  };
  const prisma = {
    invoice: {
      findUnique: jest.fn().mockResolvedValue(invoice),
      findMany: jest.fn().mockResolvedValue([window]),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'Ana' }) },
  };
  const automation = { scheduleSubscriptionNotice: jest.fn() };
  const client = prisma as unknown as PrismaService;
  return {
    invoice,
    window,
    prisma,
    client,
    automation,
    service: new SubscriptionLifecycleService(
      client,
      {} as BillingService,
      automation as unknown as AutomationService,
      {} as SubscriptionAccessService,
    ),
  };
}
describe('A5 activation is bound to the paid event cycle', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(at.getTime()));
  afterEach(() => jest.useRealTimers());
  it('permits a funded future notice without granting current access', async () => {
    const s = setup();
    await expect(
      fundedActivationCycle(s.client, 'owner', cycle, at),
    ).resolves.toEqual({
      startsAt: s.window.periodStart,
      currentAccess: false,
    });
    await s.service.notifyActivated('owner', 2, false, at, cycle);
    expect(s.automation.scheduleSubscriptionNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('01/11/2026'),
        activationCycle: cycle,
        noticeKey: 'activated:s:cycle-2',
      }),
    );
    expect(
      s.automation.scheduleSubscriptionNotice.mock.calls[0][0].content,
    ).not.toContain('continua normalmente');
  });
  it('does not let another paid cycle authorize the refunded event', async () => {
    const s = setup();
    s.invoice.payments[0].status = 'REFUNDED';
    s.prisma.invoice.findMany.mockResolvedValue([
      {
        ...s.window,
        id: 'other',
        periodStart: new Date('2026-10-01T12:00:00Z'),
      },
    ]);
    await expect(
      fundedActivationCycle(s.client, 'owner', cycle, at),
    ).resolves.toBeNull();
    await s.service.notifyActivated('owner', 2, false, at, cycle);
    expect(s.automation.scheduleSubscriptionNotice).not.toHaveBeenCalled();
  });
  it.each(['CANCELED', 'EXPIRED'])(
    'suppresses events after %s',
    async (status) => {
      const s = setup();
      s.invoice.subscription.status = status;
      await expect(
        fundedActivationCycle(s.client, 'owner', cycle, at),
      ).resolves.toBeNull();
    },
  );
  it.each([
    { subscriptionId: 'foreign' },
    { invoiceId: 'other' },
    { paymentId: 'other' },
    { cycleNumber: 3 },
  ])('requires the same cycle and payment %j', async (change) => {
    const s = setup();
    if (change.invoiceId) s.prisma.invoice.findUnique.mockResolvedValue(null);
    await expect(
      fundedActivationCycle(s.client, 'owner', { ...cycle, ...change }, at),
    ).resolves.toBeNull();
  });
  it('rejects a foreign customer and a cycle already elapsed', async () => {
    const s = setup();
    await expect(
      fundedActivationCycle(s.client, 'other', cycle, at),
    ).resolves.toBeNull();
    await expect(
      fundedActivationCycle(s.client, 'owner', cycle, new Date('2027-01-01Z')),
    ).resolves.toBeNull();
  });
  it('recognizes a current cycle without inventing a future window', async () => {
    const s = setup();
    s.window.periodStart = new Date('2026-10-01T12:00:00Z');
    await expect(
      fundedActivationCycle(s.client, 'owner', cycle, at),
    ).resolves.toEqual({ startsAt: s.window.periodStart, currentAccess: true });
  });
  it('requires a complete positive integral reference at dispatch', () => {
    expect(activationCycleReference({ ...cycle, cycleNumber: 1.5 })).toBeNull();
    expect(activationCycleReference({ ...cycle, paymentId: '' })).toBeNull();
    expect(activationCycleReference(cycle)).toEqual(cycle);
  });
});
