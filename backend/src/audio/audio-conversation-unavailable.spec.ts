import type { ConfigService } from '@nestjs/config';
import type { AIService } from '../ai/ai.service';
import type { AIUsageService } from '../ai/ai-usage.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { ReservationService } from '../entitlements/reservation.service';
import { INTERNAL_EVENT } from '../event-bus/event-bus.constants';
import type { EventBusService } from '../event-bus/event-bus.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { MediaService } from '../storage/media.service';
import type { UsageService } from '../usage/usage.service';
import { AudioConversationService } from './audio-conversation.service';
import { AUDIO_UNAVAILABLE_SOURCE } from './audio-notice.constants';
import type { AudioTranscriptionGateway } from './audio-transcription.gateway';

const USER = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

describe('AudioConversationService.notifyUnavailable', () => {
  it('answers an owned inbound audio once with a fixed text and no transcription effects', async () => {
    const s = createSubject();

    await s.service.notifyUnavailable({ userId: USER, messageId: 'audio-id' });

    expect(s.prisma.message.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'audio-id',
          direction: 'INBOUND',
          type: 'AUDIO',
          conversation: { userId: USER, status: 'ACTIVE' },
        },
      }),
    );
    expect(s.transaction.$queryRaw).toHaveBeenCalledTimes(1);
    expect(s.transaction.scheduledMessage.create).toHaveBeenCalledTimes(1);
    const created = s.transaction.scheduledMessage.create.mock.calls[0][0].data;
    expect(created).toMatchObject({
      userId: USER,
      conversationId: 'conversation-id',
      automationRuleId: 'daily-coach-rule-id',
      context: {
        source: AUDIO_UNAVAILABLE_SOURCE,
        audioSourceMessageId: 'audio-id',
      },
    });
    expect(created.content).toContain('Ainda não consigo ouvir áudios');
    expect(created.content).toContain('por escrito');
    expect(s.transaction.userAutomationPreference.upsert).toHaveBeenCalled();
    expect(s.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
        aggregateId: 'notice-id',
      }),
      s.transaction,
    );
    expect(s.provider.transcribe).not.toHaveBeenCalled();
    expect(s.prisma.aIJob.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['an earlier notice or clarification', 'scheduled'],
    ['an audio already handled by transcription', 'job'],
  ] as const)('does not answer twice after %s', async (_name, existing) => {
    const s = createSubject();
    if (existing === 'scheduled')
      s.transaction.scheduledMessage.findFirst.mockResolvedValue({
        id: 'previous',
      });
    else s.transaction.aIJob.findFirst.mockResolvedValue({ id: 'job-id' });

    await s.service.notifyUnavailable({ userId: USER, messageId: 'audio-id' });

    expect(s.transaction.scheduledMessage.create).not.toHaveBeenCalled();
    expect(s.events.publish).not.toHaveBeenCalled();
    expect(s.transaction.scheduledMessage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          context: { path: ['audioSourceMessageId'], equals: 'audio-id' },
        }),
      }),
    );
  });

  it('ignores a foreign, non-audio or missing source', async () => {
    const s = createSubject({ source: null });

    await s.service.notifyUnavailable({ userId: USER, messageId: 'audio-id' });

    expect(s.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('stays out of the way when transcription is enabled for the user', async () => {
    const s = createSubject({
      config: {
        AUDIO_TRANSCRIPTION_MODE: 'CANARY',
        AUDIO_TRANSCRIPTION_CANARY_USER_IDS: USER,
      },
    });

    await s.service.notifyUnavailable({ userId: USER, messageId: 'audio-id' });

    expect(s.prisma.message.findFirst).not.toHaveBeenCalled();
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('fails the event for retry instead of silently dropping when the coach rule is unavailable', async () => {
    const s = createSubject();
    s.transaction.automationRule.findUnique.mockResolvedValue({
      id: 'daily-coach-rule-id',
      enabled: false,
    });

    await expect(
      s.service.notifyUnavailable({ userId: USER, messageId: 'audio-id' }),
    ).rejects.toThrow('Audio unavailable automation unavailable');
    expect(s.transaction.scheduledMessage.create).not.toHaveBeenCalled();
  });

  it('B4: still replies through REQUESTED_REPLY when DAILY_COACH is off', async () => {
    const s = createSubject();
    s.transaction.automationRule.findUnique.mockResolvedValue({
      id: 'daily-coach-rule-id',
      enabled: false,
    });
    s.transaction.automationRule.upsert.mockResolvedValue({
      id: 'requested-reply-rule-id',
      code: 'REQUESTED_REPLY',
      enabled: true,
    });
    await s.service.notifyUnavailable({ userId: USER, messageId: 'audio-id' });
    expect(s.transaction.scheduledMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          automationRuleId: 'requested-reply-rule-id',
        }),
      }),
    );
  });
});

function createSubject(
  options: {
    source?: { id: string; conversationId: string } | null;
    config?: Record<string, string>;
  } = {},
) {
  const transaction = {
    $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
    aIJob: { findFirst: jest.fn().mockResolvedValue(null) },
    scheduledMessage: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'notice-id' }),
    },
    automationRule: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'daily-coach-rule-id', enabled: true }),
      // B4: fallback REQUESTED_REPLY rule when DAILY_COACH is off.
      upsert: jest.fn().mockResolvedValue({
        id: 'requested-reply-rule-id',
        code: 'REQUESTED_REPLY',
        enabled: false,
      }),
    },
    userAutomationPreference: {
      upsert: jest.fn().mockResolvedValue({ id: 'preferences-id' }),
    },
  };
  const prisma = {
    message: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.source === undefined
            ? { id: 'audio-id', conversationId: 'conversation-id' }
            : options.source,
        ),
    },
    aIJob: { upsert: jest.fn() },
    $transaction: jest.fn(
      (operation: (client: typeof transaction) => unknown) =>
        operation(transaction),
    ),
  };
  const events = { publish: jest.fn().mockResolvedValue({ id: 'outbox-id' }) };
  const provider = { transcribe: jest.fn(), configuration: jest.fn() };
  const values: Record<string, string> = options.config ?? {};
  const config = { get: jest.fn((key: string) => values[key]) };
  const service = new AudioConversationService(
    prisma as unknown as PrismaService,
    {} as MediaService,
    provider as unknown as AudioTranscriptionGateway,
    {} as AIService,
    {} as AIUsageService,
    events as unknown as EventBusService,
    config as unknown as ConfigService,
    {} as ReservationService,
    {} as UsageService,
    {} as EntitlementsService,
  );
  return { service, prisma, transaction, events, provider };
}
