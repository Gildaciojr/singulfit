import { INTERNAL_EVENT } from '../event-bus/event-bus.constants';
import {
  WORKOUT_GENERATION_ACK_SOURCE,
  WORKOUT_GENERATION_ACK_TEXT,
  scheduleWorkoutGenerationAck,
} from './workout-generation-acknowledgement';

function prisma(options: { owned?: boolean; existing?: boolean } = {}) {
  const transaction = {
    $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
    message: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.owned === false ? null : { id: 'request-id' }),
    },
    scheduledMessage: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.existing ? { id: 'ack-id' } : null),
      create: jest.fn().mockResolvedValue({ id: 'ack-id' }),
    },
    automationRule: {
      findUnique: jest.fn().mockResolvedValue({ id: 'rule-id', enabled: true }),
    },
    userAutomationPreference: { upsert: jest.fn() },
    outboxEvent: { create: jest.fn() },
  };
  return {
    transaction,
    client: {
      $transaction: jest.fn(
        (operation: (tx: typeof transaction) => Promise<unknown>) =>
          operation(transaction),
      ),
    },
  };
}
const input = {
  userId: 'user-id',
  conversationId: 'conversation-id',
  messageId: 'request-id',
  effect: 'GENERATE' as const,
  at: new Date('2026-10-22T19:00:00Z'),
};

describe('workout generation acknowledgement (B2, 22/10)', () => {
  it('schedules one immediate acknowledgement, distinct from the final answer', async () => {
    const p = prisma();
    await expect(
      scheduleWorkoutGenerationAck(p.client as never, input),
    ).resolves.toBe(true);
    expect(p.transaction.scheduledMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scheduledFor: input.at,
        content: WORKOUT_GENERATION_ACK_TEXT.GENERATE,
        context: {
          sourceMessageId: 'request-id',
          source: WORKOUT_GENERATION_ACK_SOURCE,
          acknowledgedMessageId: 'request-id',
        },
      }),
    });
    expect(p.transaction.outboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
        aggregateId: 'ack-id',
        availableAt: input.at,
      }),
    });
  });

  it('a retry of the same turn never repeats it', async () => {
    const p = prisma({ existing: true });
    await scheduleWorkoutGenerationAck(p.client as never, input);
    expect(p.transaction.scheduledMessage.create).not.toHaveBeenCalled();
    expect(p.transaction.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('never acknowledges a turn of another user or conversation', async () => {
    const p = prisma({ owned: false });
    await expect(
      scheduleWorkoutGenerationAck(p.client as never, input),
    ).resolves.toBe(false);
    expect(p.transaction.scheduledMessage.create).not.toHaveBeenCalled();
  });

  it('says "ajustando" for an update', async () => {
    const p = prisma();
    await scheduleWorkoutGenerationAck(p.client as never, {
      ...input,
      effect: 'UPDATE',
    });
    expect(p.transaction.scheduledMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        content: WORKOUT_GENERATION_ACK_TEXT.UPDATE,
      }),
    });
  });
});
