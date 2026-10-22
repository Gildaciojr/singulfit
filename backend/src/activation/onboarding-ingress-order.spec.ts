import { DeliveryPendingError } from '../event-bus/delivery-pending.error';
import { assertOrderedTurn } from './onboarding-ingress-order';

const receipt = {
  id: 'inbox-b',
  orderingUserId: 'user-id',
  admissionSequence: 2,
  turnProcessedAt: null,
};
const predecessor = {
  id: 'inbox-a',
  instanceName: 'instance',
  externalMessageId: 'external-a',
  admissionSequence: 1,
};

function tx(options: {
  readonly predecessors: readonly (typeof predecessor | null)[];
  readonly deadTurn?: boolean;
  readonly historical?: readonly { id: string; status: string }[];
}) {
  const findFirst = jest.fn();
  for (const value of options.predecessors) findFirst.mockResolvedValueOnce(value);
  findFirst.mockResolvedValue(null);
  const queryRaw = jest.fn((strings: TemplateStringsArray) =>
    Promise.resolve(
      strings.join('?').includes('"admissionSequence" IS NULL')
        ? (options.historical ?? [])
        : options.deadTurn
          ? [{ id: 'dead-coach-event' }]
          : [],
    ),
  );
  return {
    $queryRaw: queryRaw,
    evolutionInboundEvent: {
      findUnique: jest.fn().mockResolvedValue(receipt),
      findFirst,
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    outboxEvent: { findFirst: jest.fn().mockResolvedValue(null) },
    systemEvent: { create: jest.fn() },
  };
}

const message = {
  id: 'message-b',
  instanceName: 'instance',
  externalMessageId: 'external-b',
};

describe('assertOrderedTurn (D1, 22/10)', () => {
  const previous = process.env.ONBOARDING_INGRESS_ORDERING_MODE;
  beforeAll(() => {
    process.env.ONBOARDING_INGRESS_ORDERING_MODE = 'REQUIRED';
  });
  afterAll(() => {
    process.env.ONBOARDING_INGRESS_ORDERING_MODE = previous;
  });

  it('closes a legacy dead predecessor with an audit and releases the current turn', async () => {
    const t = tx({ predecessors: [predecessor], deadTurn: true });
    await expect(
      assertOrderedTurn(t as never, 'user-id', message, false),
    ).resolves.toBe(receipt);
    expect(t.evolutionInboundEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'inbox-a', turnProcessedAt: null },
      data: { turnProcessedAt: expect.any(Date) },
    });
    expect(t.systemEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: 'ONBOARDING_INGRESS',
        eventType: 'ORDERED_TURN_TERMINATED',
        metadata: expect.objectContaining({
          inboxEventId: 'inbox-a',
          deadOutboxEventId: 'dead-coach-event',
        }),
      }),
    });
  });

  it('keeps waiting for a predecessor that is still alive', async () => {
    const t = tx({ predecessors: [predecessor] });
    await expect(
      assertOrderedTurn(t as never, 'user-id', message, false),
    ).rejects.toBeInstanceOf(DeliveryPendingError);
    expect(t.evolutionInboundEvent.updateMany).not.toHaveBeenCalled();
  });

  it('only a historical turn still retrying waits; dead ones are excluded by the query', async () => {
    const waiting = tx({
      predecessors: [],
      historical: [{ id: 'retrying', status: 'FAILED' }],
    });
    await expect(
      assertOrderedTurn(waiting as never, 'user-id', message, false),
    ).rejects.toThrow('ORDERING_HISTORICAL_PREDECESSOR:retrying');
    const sql = (waiting.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join(
      '?',
    );
    expect(sql).toContain(
      `NOT IN ('PROCESSED'::"OutboxStatus", 'DEAD_LETTER'::"OutboxStatus")`,
    );
  });

  it('never closes anything for an urgent safety reply', async () => {
    const t = tx({ predecessors: [predecessor], deadTurn: true });
    await expect(
      assertOrderedTurn(t as never, 'user-id', message, true),
    ).resolves.toBe(receipt);
    expect(t.evolutionInboundEvent.updateMany).not.toHaveBeenCalled();
  });
});
