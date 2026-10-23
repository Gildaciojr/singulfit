import { INTERNAL_EVENT } from './event-bus.constants';
import {
  ORDERED_TURN_TERMINATED_NOTICE,
  ORDERED_TURN_TERMINATED_SOURCE,
  terminateOrderedTurn,
} from './ordered-turn-termination';

const at = new Date('2026-10-22T19:08:07.000Z');

function tx(
  options: {
    closed?: number;
    rule?: boolean;
    requested?: boolean;
    existing?: boolean;
  } = {},
) {
  return {
    $executeRaw: jest.fn().mockResolvedValue(options.closed ?? 1),
    message: {
      findFirst: jest.fn().mockResolvedValue({
        conversationId: 'conversation-id',
        conversation: { userId: 'user-id', status: 'ACTIVE' },
      }),
    },
    evolutionInboundEvent: {
      findUnique: jest.fn().mockResolvedValue({ orderingUserId: 'user-id' }),
    },
    conversation: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'conversation-id', userId: 'user-id' }),
    },
    scheduledMessage: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.existing ? { id: 'notice-id' } : null),
      create: jest.fn().mockResolvedValue({ id: 'notice-id' }),
    },
    automationRule: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.rule === false
            ? null
            : { id: 'rule-id', code: 'DAILY_COACH', enabled: true },
        ),
      // B4: fallback when DAILY_COACH is off or missing.
      upsert: jest.fn().mockResolvedValue({
        id: 'requested-rule-id',
        code: 'REQUESTED_REPLY',
        enabled: options.requested === true,
      }),
    },
    userAutomationPreference: { upsert: jest.fn() },
    outboxEvent: { create: jest.fn() },
  };
}

describe('terminateOrderedTurn (D1, 22/10)', () => {
  it('closes a dead customer text turn and schedules one terminal notice', async () => {
    const t = tx();
    await expect(
      terminateOrderedTurn(
        t as never,
        {
          id: 'dead-event',
          eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
          aggregateId: 'message-id',
        },
        at,
      ),
    ).resolves.toEqual({ turnClosed: true, noticeScheduled: true });
    expect(t.$executeRaw).toHaveBeenCalledTimes(1);
    expect(t.scheduledMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-id',
        conversationId: 'conversation-id',
        content: ORDERED_TURN_TERMINATED_NOTICE,
        context: {
          source: ORDERED_TURN_TERMINATED_SOURCE,
          terminatedEventId: 'dead-event',
        },
      }),
    });
    expect(t.outboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
        aggregateType: 'SCHEDULED_MESSAGE',
        aggregateId: 'notice-id',
      }),
    });
  });

  it('never schedules the notice twice for the same dead event', async () => {
    const t = tx({ existing: true });
    await terminateOrderedTurn(
      t as never,
      {
        id: 'dead-event',
        eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
        aggregateId: 'message-id',
      },
      at,
    );
    expect(t.scheduledMessage.create).not.toHaveBeenCalled();
    expect(t.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('B4: delivers through REQUESTED_REPLY when DAILY_COACH is off', async () => {
    const t = tx({ rule: false, requested: true });
    await expect(
      terminateOrderedTurn(
        t as never,
        {
          id: 'dead-event',
          eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
          aggregateId: 'message-id',
        },
        at,
      ),
    ).resolves.toEqual({ turnClosed: true, noticeScheduled: true });
    expect(t.scheduledMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ automationRuleId: 'requested-rule-id' }),
    });
  });

  it('still closes the turn when every delivery rule is unavailable', async () => {
    const t = tx({ rule: false });
    await expect(
      terminateOrderedTurn(
        t as never,
        {
          id: 'dead-event',
          eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
          aggregateId: 'message-id',
        },
        at,
      ),
    ).resolves.toEqual({ turnClosed: true, noticeScheduled: false });
  });

  it('closes a dead ordered inbox admission and notifies its owner', async () => {
    const t = tx();
    await expect(
      terminateOrderedTurn(
        t as never,
        {
          id: 'dead-inbox-event',
          eventType: INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED,
          aggregateId: 'inbox-id',
        },
        at,
      ),
    ).resolves.toEqual({ turnClosed: true, noticeScheduled: true });
  });

  it('never notifies for a historical inbox row without ordered admission', async () => {
    const t = tx({ closed: 0 });
    await expect(
      terminateOrderedTurn(
        t as never,
        {
          id: 'dead-inbox-event',
          eventType: INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED,
          aggregateId: 'inbox-id',
        },
        at,
      ),
    ).resolves.toEqual({ turnClosed: false, noticeScheduled: false });
    expect(t.scheduledMessage.create).not.toHaveBeenCalled();
  });

  it('ignores events that are not customer turns', async () => {
    const t = tx();
    await expect(
      terminateOrderedTurn(
        t as never,
        { id: 'x', eventType: 'MEDIA_RECEIVED', aggregateId: 'media-id' },
        at,
      ),
    ).resolves.toBeNull();
    expect(t.$executeRaw).not.toHaveBeenCalled();
  });
});
