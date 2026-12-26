import { EvolutionSendError } from '../evolution/evolution.gateway';
import { BadGatewayException, ForbiddenException } from '@nestjs/common';
import {
  CoachProfileAcquisitionCycleStatus,
  ScheduledMessageStatus,
  SubscriptionStatus,
} from '@prisma/client';
import { AUDIO_UNAVAILABLE_SOURCE } from '../audio/audio-notice.constants';
import { UNSUPPORTED_MESSAGE_SOURCE } from '../evolution/unsupported-message.policy';
import { ORDERED_TURN_TERMINATED_SOURCE } from '../event-bus/ordered-turn-termination';
import { WORKOUT_GENERATION_ACK_SOURCE } from './workout-generation-acknowledgement';
import { EvolutionGateway } from '../evolution/evolution.gateway';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { SubscriptionAccessService } from '../subscriptions/subscription-access.service';
import { AUTOMATION_RULE_CODES } from './automation.constants';
import {
  AutomationService,
  COACH_RETENTION_SOURCE,
} from './automation.service';
import { COACH_PROACTIVE_SOURCE } from './coach-proactive.contract';
import { CoachService } from './coach.service';
import { EventBusService } from '../event-bus/event-bus.service';
import { CoachIntelligenceService } from './coach-intelligence.service';
import { BehavioralIntelligenceService } from '../behavior/behavioral-intelligence.service';
import { CoachProactiveSchedulePolicy } from './coach-proactive-schedule.policy';
import { COACH_PROACTIVE_MIN_GAP_MINUTES } from './coach-proactive.contract';

describe('AutomationService', () => {
  it('persists proactive reply expiry from the actual send time', async () => {
    const s = createSubject({
      outreach: true,
      outreachSource: COACH_PROACTIVE_SOURCE,
    });
    await s.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T18:00:00Z'),
    );
    const sent = s.prisma.scheduledMessage.updateMany.mock.calls.find(
      (call) => call[0].data.status === 'SENT',
    );
    expect(sent).toBeDefined();
    const data = sent?.[0].data as
      | { responseExpiresAt: Date; sentAt: Date }
      | undefined;
    if (!data) throw new Error('Expected persisted outreach delivery');
    expect(data.responseExpiresAt.getTime() - data.sentAt.getTime()).toBe(
      24 * 60 * 60 * 1_000,
    );
  });
  function createSubject(options?: {
    dailyCoach?: boolean;
    ruleCode?: string;
    ruleEnabled?: boolean;
    remindersEnabled?: boolean;
    workoutReminderEnabled?: boolean;
    gatewayFailure?: boolean;
    subscriptionStatus?: SubscriptionStatus | null;
    canSendCoachMessage?: boolean;
    outreach?: boolean;
    sentToday?: number;
    recentSentAt?: Date;
    inFlight?: boolean;
    isActive?: boolean;
    subscriptionLifecycleNotice?: boolean;
    subscriptionPeriodEnd?: Date;
    outreachSource?: string;
    activeAcquisition?: CoachProfileAcquisitionCycleStatus | null;
  }) {
    const preferences = {
      id: 'preferences-id',
      userId: 'user-id',
      remindersEnabled: options?.remindersEnabled ?? true,
      workoutReminderEnabled: options?.workoutReminderEnabled ?? true,
      mealReminderEnabled: true,
      hydrationReminderEnabled: true,
      progressReminderEnabled: true,
    };
    const rule = {
      id: 'rule-id',
      code:
        options?.ruleCode ??
        (options?.subscriptionLifecycleNotice
          ? AUTOMATION_RULE_CODES.SUBSCRIPTION_LIFECYCLE
          : options?.dailyCoach
            ? AUTOMATION_RULE_CODES.DAILY_COACH
            : AUTOMATION_RULE_CODES.DAILY_WORKOUT),
      name: 'Treino do dia',
      enabled: options?.ruleEnabled ?? true,
    };
    const scheduledMessage = {
      id: 'scheduled-id',
      userId: 'user-id',
      automationRuleId: rule.id,
      conversationId: 'conversation-id',
      scheduledFor: new Date('2026-06-10T12:00:00.000Z'),
      status: ScheduledMessageStatus.PENDING,
      content: 'Treino personalizado',
      context: options?.subscriptionLifecycleNotice
        ? {
            source: 'SUBSCRIPTION_LIFECYCLE',
            noticeKey: 'subscription-id:2026-06-13T12:00:00.000Z:before-3',
          }
        : options?.outreach
          ? { source: options.outreachSource ?? COACH_RETENTION_SOURCE }
          : {},
      automationRule: rule,
    };
    const transaction = {
      invoice: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      message: { findFirst: jest.fn().mockResolvedValue({ id: 'source-id' }) },
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ id: 'conversation-id' }),
      },
      evolutionInboundEvent: {
        findUnique: jest.fn().mockResolvedValue({ id: 'inbound-event-id' }),
      },
      scheduledMessage: {
        upsert: jest.fn().mockResolvedValue(scheduledMessage),
        create: jest.fn().mockResolvedValue(scheduledMessage),
        findUnique: jest.fn().mockResolvedValue({
          ...scheduledMessage,
          user: {
            isActive: options?.isActive ?? true,
            phone: '11999999999',
            phoneE164: '+5511999999999',
            preferences: {
              timezone: 'America/Sao_Paulo',
              preferredWakeUpTime: '08:00',
              preferredSleepTime: '23:00',
            },
          },
        }),
        findMany: jest.fn().mockResolvedValue(
          Array.from({ length: options?.sentToday ?? 0 }, () => ({
            sentAt: new Date('2026-06-10T12:00:00.000Z'),
          })),
        ),
        findFirst: jest
          .fn()
          .mockImplementation(
            (args: { where: { status: ScheduledMessageStatus } }) =>
              Promise.resolve(
                args.where.status === ScheduledMessageStatus.SENDING
                  ? options?.inFlight
                    ? { id: 'in-flight-id' }
                    : null
                  : options?.recentSentAt
                    ? { sentAt: options.recentSentAt }
                    : null,
              ),
          ),
        update: jest
          .fn()
          .mockImplementation(
            (args: { data: { status: ScheduledMessageStatus } }) =>
              Promise.resolve({
                ...scheduledMessage,
                status: args.data.status,
                user: {
                  isActive: options?.isActive ?? true,
                  phone: '11999999999',
                  phoneE164: '+5511999999999',
                  preferences: {
                    timezone: 'America/Sao_Paulo',
                    preferredWakeUpTime: '08:00',
                    preferredSleepTime: '23:00',
                  },
                },
              }),
          ),
      },
      coachMessage: {
        upsert: jest.fn().mockResolvedValue({
          id: 'coach-message-id',
          content: 'Mensagem proativa natural',
        }),
      },
      userAutomationPreference: {
        findUnique: jest.fn().mockResolvedValue(preferences),
      },
      subscription: {
        findFirst: jest.fn().mockResolvedValue(
          options?.subscriptionStatus === null
            ? null
            : {
                id: 'subscription-id',
                status:
                  options?.subscriptionStatus ?? SubscriptionStatus.ACTIVE,
                currentPeriodEnd:
                  options?.subscriptionPeriodEnd ??
                  new Date('2026-06-13T12:00:00.000Z'),
                cancelAtPeriodEnd: false,
              },
        ),
      },
      coachProfileAcquisitionCycle: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            options?.activeAcquisition
              ? { id: 'active-cycle-id', status: options.activeAcquisition }
              : null,
          ),
      },
    };
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      habitSnapshot: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      coachMessage: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      churnRiskAssessment: {
        findUnique: jest.fn().mockResolvedValue({
          level: 'HIGH',
          daysInactive: 8,
        }),
      },
      userAutomationPreference: {
        upsert: jest.fn().mockResolvedValue(preferences),
      },
      automationRule: {
        findUnique: jest.fn().mockResolvedValue(rule),
        findMany: jest.fn().mockResolvedValue([rule]),
      },
      scheduledMessage: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest.fn().mockResolvedValue(scheduledMessage),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([scheduledMessage])
          .mockResolvedValue([]),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          ...scheduledMessage,
          status: ScheduledMessageStatus.SENT,
        }),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn(
        (operation: (client: typeof transaction) => unknown) =>
          operation(transaction),
      ),
    };
    const subscriptionsService = {
      getProfileSubscription: jest.fn().mockResolvedValue({
        status: SubscriptionStatus.ACTIVE,
      }),
    };
    const coachService = {
      generateContent: jest.fn().mockResolvedValue('Treino personalizado'),
      generateProactiveContent: jest.fn().mockResolvedValue({
        content: 'Mensagem proativa natural',
        operationKey: 'proactive-operation-key',
        context: {
          workoutPlanId: 'workout-plan-id',
          workoutSessionSequence: 2,
          workoutSessionLabel: 'Costas e bíceps',
        },
      }),
      generateOnboardingKickoff: jest
        .fn()
        .mockResolvedValue('Mensagem premium inicial'),
    };
    const evolutionGateway = {
      findAcceptedWorkout: jest.fn().mockResolvedValue(null),
      sendText: options?.gatewayFailure
        ? jest
            .fn()
            .mockRejectedValue(
              new BadGatewayException('Evolution indisponível'),
            )
        : jest.fn().mockResolvedValue({
            externalMessageId: 'external-id',
          }),
    };
    const subscriptionAccessService = {
      requireAccess:
        options?.subscriptionStatus === null
          ? jest
              .fn()
              .mockRejectedValue(new ForbiddenException('Assinatura expirada'))
          : jest.fn().mockResolvedValue({
              status: options?.subscriptionStatus ?? SubscriptionStatus.ACTIVE,
            }),
      requireAccessInTransaction:
        options?.subscriptionStatus === null
          ? jest
              .fn()
              .mockRejectedValue(new ForbiddenException('Assinatura expirada'))
          : jest.fn().mockResolvedValue({
              status: options?.subscriptionStatus ?? SubscriptionStatus.ACTIVE,
            }),
    };
    const coachIntelligence = {
      recalculateUser: jest.fn().mockResolvedValue({}),
      getExperienceSignals: jest.fn().mockResolvedValue({
        whatsapp: {
          preferredHourUtc: null,
        },
        canSendCoachMessage: options?.canSendCoachMessage ?? true,
      }),
    };
    const behavioralIntelligence = {
      preferredScheduleHour: jest.fn().mockResolvedValue(9),
    };
    const eventBus = {
      publish: jest.fn().mockResolvedValue({ id: 'outbox-id' }),
    };
    const service = new AutomationService(
      prisma as unknown as PrismaService,
      subscriptionsService as unknown as SubscriptionsService,
      coachService as unknown as CoachService,
      evolutionGateway as unknown as EvolutionGateway,
      subscriptionAccessService as unknown as SubscriptionAccessService,
      eventBus as unknown as EventBusService,
      coachIntelligence as unknown as CoachIntelligenceService,
      behavioralIntelligence as unknown as BehavioralIntelligenceService,
      new CoachProactiveSchedulePolicy(),
    );

    return {
      service,
      prisma,
      transaction,
      subscriptionsService,
      coachService,
      evolutionGateway,
      subscriptionAccessService,
      coachIntelligence,
      behavioralIntelligence,
      eventBus,
      preferences,
      rule,
      scheduledMessage,
    };
  }

  function orderedDelivery(intent = 'WORKOUT', legacy = false) {
    const subject = createSubject();
    const messages = Array.from({ length: 3 }, (_, partIndex) => ({
      ...subject.scheduledMessage,
      id: `part-${partIndex}`,
      status: ScheduledMessageStatus.PENDING as ScheduledMessageStatus,
      content: `Part ${partIndex}`,
      context: {
        source: 'WHATSAPP_COACH_COMMAND',
        sourceMessageId: 'source-id',
        intent,
        ...(legacy ? {} : { deliveryMode: 'ORDERED_COACH_RESPONSE_BATCH' }),
        partIndex,
        partCount: 3,
      },
      user: {
        isActive: true,
        phone: '5511999999999',
        phoneE164: '5511999999999',
        preferences: {},
      },
    }));
    const get = (id: string) => {
      const message = messages.find((item) => item.id === id);
      if (!message) throw new Error('message missing');
      return message;
    };
    subject.transaction.scheduledMessage.findUnique.mockImplementation(
      (input: { where: { id: string } }) =>
        Promise.resolve(get(input.where.id)),
    );
    subject.transaction.scheduledMessage.findMany.mockImplementation(
      (input: { where: { AND: readonly { context: { lt?: number } }[] } }) => {
        const index =
          input.where.AND.find((item) => item.context.lt !== undefined)?.context
            .lt ?? 0;
        return Promise.resolve(
          messages.filter((item) => item.context.partIndex < index),
        );
      },
    );
    subject.transaction.scheduledMessage.update.mockImplementation(
      (input: {
        where: { id: string };
        data: { status: ScheduledMessageStatus };
      }) => {
        const message = get(input.where.id);
        Object.assign(message, input.data);
        return Promise.resolve(message);
      },
    );
    subject.prisma.scheduledMessage.updateMany.mockImplementation(
      (input: {
        where: { id: string; status: ScheduledMessageStatus };
        data: { status: ScheduledMessageStatus };
      }) => {
        const message = get(input.where.id);
        if (message.status !== input.where.status)
          return Promise.resolve({ count: 0 });
        Object.assign(message, input.data);
        return Promise.resolve({ count: 1 });
      },
    );
    subject.prisma.scheduledMessage.findUniqueOrThrow.mockImplementation(
      (input: { where: { id: string } }) =>
        Promise.resolve(get(input.where.id)),
    );
    return { ...subject, messages };
  }
  it.each(['DIET', 'WORKOUT', 'BOTH', 'UNKNOWN'])(
    'never sends a %s successor before all predecessors are SENT, including the legacy due scanner path',
    async (intent) => {
      const subject = orderedDelivery(intent, true);
      const at = new Date('2026-06-10T12:05:00Z');
      const blocked = await subject.service.sendScheduledMessage('part-1', at);
      expect(blocked.status).toBe(ScheduledMessageStatus.PENDING);
      expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
      subject.messages[0].status = ScheduledMessageStatus.FAILED;
      await subject.service.sendScheduledMessage('part-1', at);
      expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
      subject.messages[0].status = ScheduledMessageStatus.SENT;
      await subject.service.sendScheduledMessage('part-2', at);
      expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
      await subject.service.sendScheduledMessage('part-1', at);
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['DIET', 'WORKOUT', 'BOTH', 'UNKNOWN'])(
    'retries only the failed %s part and skips previously SENT parts on duplicate delivery',
    async (intent) => {
      const subject = orderedDelivery(intent);
      const at = new Date('2026-06-10T12:05:00Z');
      subject.evolutionGateway.sendText
        .mockResolvedValueOnce({ externalMessageId: 'part-0-external' })
        .mockRejectedValueOnce(
          new EvolutionSendError('part-1-failed', true, 429),
        )
        .mockResolvedValue({ externalMessageId: 'sent' });
      await subject.service.sendScheduledMessage('part-0', at);
      await expect(
        subject.service.sendScheduledMessage('part-1', at),
      ).rejects.toThrow('part-1-failed');
      expect(subject.messages.map((item) => item.status)).toEqual([
        'SENT',
        'FAILED',
        'PENDING',
      ]);
      for (const id of ['part-0', 'part-1', 'part-2'])
        await subject.service.sendScheduledMessage(id, at);
      const sentContents = subject.evolutionGateway.sendText.mock.calls.map(
        (call: readonly { text: string }[]) =>
          call[0].text.split('\n\nRef. ')[0],
      );
      expect(sentContents).toEqual(['Part 0', 'Part 1', 'Part 1', 'Part 2']);
      for (const id of ['part-0', 'part-1', 'part-2'])
        await subject.service.sendScheduledMessage(id, at);
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(4);
      expect(subject.messages.every((item) => item.status === 'SENT')).toBe(
        true,
      );
    },
  );

  it.each(['lost-http-response', 'lost-database-ack'] as const)(
    'never repeats an accepted workout part after %s, replay past the normal lease',
    async (failure) => {
      const subject = orderedDelivery();
      const received: string[] = [];
      const at = new Date('2026-06-10T12:05:00Z');
      subject.evolutionGateway.sendText.mockImplementation(
        async ({ text }: { text: string }) => {
          received.push(text);
          if (failure === 'lost-http-response')
            throw new EvolutionSendError('response lost', true);
          return { externalMessageId: 'accepted-part' };
        },
      );
      if (failure === 'lost-database-ack') {
        for (let i = 0; i < 3; i++)
          subject.prisma.scheduledMessage.updateMany.mockRejectedValueOnce(
            new Error('database unavailable'),
          );
      }
      await expect(
        subject.service.sendScheduledMessage('part-0', at),
      ).rejects.toThrow();
      const later = new Date(at.getTime() + 600_000);
      await subject.service.sendScheduledMessage('part-0', later);
      await subject.service.sendScheduledMessage('part-1', later);
      expect(received).toEqual([expect.stringContaining('Part 0')]);
      expect(subject.messages[0]).toMatchObject({
        status: 'SENDING',
        leaseExpiresAt: expect.any(Date),
      });
      expect(subject.messages[1].status).toBe('PENDING');
      subject.evolutionGateway.findAcceptedWorkout.mockImplementation(
        async (_number: string, text: string) =>
          received.includes(text) ? 'accepted-part' : null,
      );
      subject.evolutionGateway.sendText.mockImplementation(
        async ({ text }: { text: string }) => {
          received.push(text);
          return { externalMessageId: 'part-' + received.length };
        },
      );
      const next = new Date(later.getTime() + 180_000);
      for (const id of [
        'part-0',
        'part-1',
        'part-2',
        'part-0',
        'part-1',
        'part-2',
      ])
        await subject.service.sendScheduledMessage(id, next);
      expect(received.map((text) => text.split('\n\nRef. ')[0])).toEqual([
        'Part 0',
        'Part 1',
        'Part 2',
      ]);
      expect(subject.messages.every((part) => part.status === 'SENT')).toBe(
        true,
      );
    },
  );

  it('alerts once when Evolution never confirms and resumes after an operator sees the exact reference', async () => {
    const subject = orderedDelivery();
    const at = new Date('2026-06-10T12:05:00Z');
    const later = (minutes: number) =>
      new Date(at.getTime() + minutes * 60_000);
    const received: string[] = [];
    subject.evolutionGateway.sendText.mockImplementation(
      async ({ text }: { text: string }) => {
        received.push(text);
        if (received.length === 1)
          throw new EvolutionSendError('response lost', true);
        return { externalMessageId: 'accepted-' + received.length };
      },
    );
    subject.prisma.scheduledMessage.findUnique.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(subject.messages.find((row) => row.id === where.id)),
    );
    await expect(
      subject.service.sendScheduledMessage('part-0', at),
    ).rejects.toThrow();
    await subject.service.sendScheduledMessage('part-0', later(2));
    expect(subject.messages[0].context).not.toHaveProperty('deliveryAlert');
    await subject.service.sendScheduledMessage('part-0', later(10));
    await subject.service.sendScheduledMessage('part-0', later(15));
    expect(subject.messages[0].context).toMatchObject({
      deliveryAlert: true,
      deliveryAlertAt: later(10).toISOString(),
    });
    await expect(
      subject.service.confirmObservedWorkout('part-0', 'incorrect', 'admin'),
    ).rejects.toThrow();
    await subject.service.sendScheduledMessage('part-1', later(16));
    expect(received).toHaveLength(1);
    const reference = received[0].split('Ref. ')[1];
    for (let i = 0; i < 2; i++) {
      await subject.service.confirmObservedWorkout(
        'part-0',
        reference,
        'admin',
      );
      for (const id of ['part-0', 'part-1', 'part-2'])
        await subject.service.sendScheduledMessage(id, later(18));
    }
    expect(received.map((text) => text.split('\n\nRef. ')[0])).toEqual([
      'Part 0',
      'Part 1',
      'Part 2',
    ]);
  });

  it.each([true, false])(
    'resolves a missing middle part after final history check (found=%s)',
    async (found) => {
      const subject = orderedDelivery();
      const at = new Date('2026-06-10T12:05:00Z');
      const later = new Date(at.getTime() + 600_000);
      const gateway = subject.evolutionGateway;
      gateway.sendText
        .mockResolvedValueOnce({ externalMessageId: 'first' })
        .mockRejectedValueOnce(new EvolutionSendError('lost', true))
        .mockResolvedValue({ externalMessageId: 'sent' });
      await subject.service.sendScheduledMessage('part-0', at);
      await expect(
        subject.service.sendScheduledMessage('part-1', at),
      ).rejects.toThrow();
      await subject.service.sendScheduledMessage('part-1', later);
      subject.prisma.scheduledMessage.findUnique.mockImplementation(() =>
        Promise.resolve(subject.messages[1]),
      );
      const ref = gateway.sendText.mock.calls[1][0].text.split('Ref. ')[1];
      gateway.findAcceptedWorkout.mockResolvedValue(found ? 'existing' : null);
      await subject.service.requeueMissingWorkout('part-1', ref, 'admin');
      await expect(
        subject.service.requeueMissingWorkout('part-1', ref, 'admin'),
      ).rejects.toThrow();
      for (const id of ['part-0', 'part-1', 'part-2', 'part-1', 'part-2'])
        await subject.service.sendScheduledMessage(id, later);
      const attempts = gateway.sendText.mock.calls.map(
        ([input]) => input.text.split('\n\nRef. ')[0],
      );
      expect(attempts).toEqual(
        found
          ? ['Part 0', 'Part 1', 'Part 2']
          : ['Part 0', 'Part 1', 'Part 1', 'Part 2'],
      );
      expect(subject.messages.every((part) => part.status === 'SENT')).toBe(
        true,
      );
    },
  );

  it('creates default preferences on first read', async () => {
    const subject = createSubject();

    await expect(subject.service.getPreferences('user-id')).resolves.toBe(
      subject.preferences,
    );
    expect(subject.prisma.userAutomationPreference.upsert).toHaveBeenCalledWith(
      {
        where: {
          userId: 'user-id',
        },
        update: {},
        create: {
          userId: 'user-id',
        },
      },
    );
  });

  it('cancels pending workout messages when its preference is disabled', async () => {
    const subject = createSubject({
      workoutReminderEnabled: false,
    });

    await subject.service.updatePreferences('user-id', {
      workoutReminderEnabled: false,
    });

    expect(subject.prisma.scheduledMessage.updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-id',
        status: ScheduledMessageStatus.PENDING,
        automationRule: {
          code: {
            in: [AUTOMATION_RULE_CODES.DAILY_WORKOUT],
          },
        },
      },
      data: {
        status: ScheduledMessageStatus.CANCELED,
      },
    });
  });

  it('schedules personalized content idempotently', async () => {
    const subject = createSubject();
    const scheduledFor = new Date('2026-06-10T12:00:00.000Z');

    await expect(
      subject.service.scheduleMessage(
        'user-id',
        AUTOMATION_RULE_CODES.DAILY_WORKOUT,
        scheduledFor,
      ),
    ).resolves.toBe(subject.scheduledMessage);
    expect(subject.coachService.generateContent).toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.DAILY_WORKOUT,
      scheduledFor,
    );
    expect(subject.transaction.scheduledMessage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_automationRuleId_scheduledFor: {
            userId: 'user-id',
            automationRuleId: 'rule-id',
            scheduledFor,
          },
        },
      }),
    );
  });

  it('schedules an onboarding kickoff through the existing automation outbox', async () => {
    const subject = createSubject();
    const scheduledFor = new Date('2026-06-10T12:00:00.000Z');

    await expect(
      subject.service.scheduleOnboardingKickoff('user-id', scheduledFor),
    ).resolves.toBe(subject.scheduledMessage);
    expect(
      subject.subscriptionsService.getProfileSubscription,
    ).toHaveBeenCalledWith('user-id');
    expect(subject.coachIntelligence.recalculateUser).toHaveBeenCalledWith(
      'user-id',
      scheduledFor,
    );
    expect(subject.coachService.generateOnboardingKickoff).toHaveBeenCalledWith(
      'user-id',
    );
    expect(subject.transaction.scheduledMessage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          content: 'Mensagem premium inicial',
        }),
      }),
    );
    expect(subject.eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'AUTOMATION_TRIGGERED',
        aggregateType: 'SCHEDULED_MESSAGE',
        payload: expect.objectContaining({
          scheduledMessageId: 'scheduled-id',
          source: 'ONBOARDING_COMPLETED',
        }),
      }),
      subject.transaction,
    );
  });

  it('keeps onboarding kickoff scheduling available when coach recalculation lacks enough context', async () => {
    const subject = createSubject();
    subject.coachIntelligence.recalculateUser.mockRejectedValueOnce(
      new Error('Contexto insuficiente'),
    );

    await expect(
      subject.service.scheduleOnboardingKickoff(
        'user-id',
        new Date('2026-06-10T12:00:00.000Z'),
      ),
    ).resolves.toBe(subject.scheduledMessage);
    expect(subject.coachService.generateOnboardingKickoff).toHaveBeenCalled();
  });

  it('blocks scheduling when the user disabled the rule category', async () => {
    const subject = createSubject({
      workoutReminderEnabled: false,
    });

    await expect(
      subject.service.scheduleMessage(
        'user-id',
        AUTOMATION_RULE_CODES.DAILY_WORKOUT,
        new Date('2026-06-10T12:00:00.000Z'),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(subject.coachService.generateContent).not.toHaveBeenCalled();
  });

  it('sends a due message once under an advisory lock', async () => {
    const subject = createSubject();

    await expect(
      subject.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00.000Z'),
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        status: ScheduledMessageStatus.SENT,
      }),
    );
    expect(subject.transaction.$queryRaw).toHaveBeenCalled();
    expect(subject.evolutionGateway.sendText).toHaveBeenCalledWith({
      number: '+5511999999999',
      text: 'Treino personalizado',
    });
    expect(subject.prisma.scheduledMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'scheduled-id' }),
        data: expect.objectContaining({
          status: ScheduledMessageStatus.SENT,
          externalMessageId: 'external-id',
        }),
      }),
    );
  });
  it.each([true, false])(
    'sends an owned inbound response with reminders disabled=%s',
    async (disabled) => {
      const s = createSubject();
      s.rule.code = AUTOMATION_RULE_CODES.DAILY_COACH;
      s.preferences.remindersEnabled = !disabled;
      s.preferences.progressReminderEnabled = !disabled;
      s.transaction.scheduledMessage.findUnique.mockResolvedValue({
        ...s.scheduledMessage,
        conversationId: 'conversation-id',
        context: {
          source: 'WHATSAPP_COACH_COMMAND',
          sourceMessageId: 'source-id',
        },
        user: {
          isActive: true,
          phone: '11999999999',
          phoneE164: '+5511999999999',
          preferences: {
            timezone: 'America/Sao_Paulo',
            preferredWakeUpTime: '08:00',
            preferredSleepTime: '23:00',
          },
        },
      });
      await s.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00Z'),
      );
      expect(s.evolutionGateway.sendText).toHaveBeenCalledTimes(1);
      expect(
        s.subscriptionAccessService.requireAccessInTransaction,
      ).toHaveBeenCalled();
      expect(s.transaction.message.findFirst).toHaveBeenCalledWith({
        where: {
          id: 'source-id',
          conversationId: 'conversation-id',
          direction: 'INBOUND',
          type: 'TEXT',
          conversation: { userId: 'user-id', status: 'ACTIVE' },
        },
        select: { id: true },
      });
    },
  );
  it('keeps automatic DAILY_COACH canceled when progress reminders are disabled', async () => {
    const s = createSubject();
    s.rule.code = AUTOMATION_RULE_CODES.DAILY_COACH;
    s.preferences.progressReminderEnabled = false;
    await s.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00Z'),
    );
    expect(s.evolutionGateway.sendText).not.toHaveBeenCalled();
  });
  it('does not bypass reminder preferences for a foreign or missing inbound', async () => {
    const s = createSubject();
    s.rule.code = AUTOMATION_RULE_CODES.DAILY_COACH;
    s.preferences.progressReminderEnabled = false;
    s.transaction.message.findFirst.mockResolvedValue(null);
    s.transaction.scheduledMessage.findUnique.mockResolvedValue({
      ...s.scheduledMessage,
      conversationId: 'conversation-id',
      context: {
        source: 'WHATSAPP_COACH_COMMAND',
        sourceMessageId: 'source-id',
      },
      user: {
        isActive: true,
        phone: '11999999999',
        phoneE164: '+5511999999999',
        preferences: {
          timezone: 'America/Sao_Paulo',
          preferredWakeUpTime: '08:00',
          preferredSleepTime: '23:00',
        },
      },
    });
    await s.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00Z'),
    );
    expect(s.evolutionGateway.sendText).not.toHaveBeenCalled();
  });

  it.each([
    [COACH_PROACTIVE_SOURCE, CoachProfileAcquisitionCycleStatus.ASKED],
    [
      COACH_RETENTION_SOURCE,
      CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING,
    ],
  ])(
    'cancels low-priority %s outreach while acquisition is %s',
    async (outreachSource, activeAcquisition) => {
      const subject = createSubject({
        outreach: true,
        outreachSource,
        activeAcquisition,
      });

      await expect(
        subject.service.sendScheduledMessage(
          'scheduled-id',
          new Date('2026-06-10T13:00:00.000Z'),
        ),
      ).resolves.toEqual(
        expect.objectContaining({ status: ScheduledMessageStatus.CANCELED }),
      );
      expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
      expect(subject.transaction.scheduledMessage.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: ScheduledMessageStatus.CANCELED,
            leaseExpiresAt: null,
          }),
        }),
      );
      expect(subject.prisma.scheduledMessage.updateMany).not.toHaveBeenCalled();
    },
  );

  it('does not suppress controlled outreach for an expired or inactive cycle', async () => {
    const subject = createSubject({ outreach: true });
    await subject.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00.000Z'),
    );
    expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(1);
  });

  it('does not suppress subscription lifecycle or requested command messages', async () => {
    const lifecycle = createSubject({
      subscriptionLifecycleNotice: true,
      activeAcquisition: CoachProfileAcquisitionCycleStatus.ASKED,
    });
    await lifecycle.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00.000Z'),
    );
    expect(lifecycle.evolutionGateway.sendText).toHaveBeenCalledTimes(1);

    const command = createSubject({
      outreach: true,
      outreachSource: 'WHATSAPP_COACH_COMMAND',
      activeAcquisition: CoachProfileAcquisitionCycleStatus.ASKED,
    });
    await expect(
      command.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00.000Z'),
      ),
    ).resolves.toEqual(
      expect.objectContaining({ status: ScheduledMessageStatus.SENT }),
    );
    expect(command.scheduledMessage.context).toEqual({
      source: 'WHATSAPP_COACH_COMMAND',
    });
    expect(command.evolutionGateway.sendText).toHaveBeenCalledTimes(1);
    expect(command.prisma.scheduledMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ScheduledMessageStatus.SENT,
          externalMessageId: 'external-id',
          sentAt: expect.any(Date),
        }),
      }),
    );
  });

  it.each([false, true])(
    'revalidates the activation cycle at actual dispatch; funded=%s',
    async (funded) => {
      const s = createSubject({ subscriptionLifecycleNotice: true });
      const at = new Date('2026-06-10T13:00:00Z');
      Object.assign(s.scheduledMessage.context, {
        noticeKey: 'activated:subscription-id:cycle-2',
        activationCycle: {
          subscriptionId: 'subscription-id',
          invoiceId: 'invoice-id',
          paymentId: 'payment-id',
          cycleNumber: 2,
        },
      });
      s.transaction.invoice.findUnique.mockResolvedValue({
        subscriptionId: 'subscription-id',
        cycleNumber: 2,
        status: 'PAID',
        subscription: {
          user: { isActive: true },
          currentPeriodEnd: new Date('2026-07-01T00:00:00Z'),
          userId: 'user-id',
          status: 'ACTIVE',
          endedAt: null,
          plan: { isActive: true, billingIntervalCount: 1 },
        },
        payments: [
          { id: 'payment-id', status: funded ? 'APPROVED' : 'REFUNDED' },
        ],
      });
      s.transaction.invoice.findMany.mockResolvedValue([
        {
          id: 'invoice-id',
          cycleNumber: 2,
          periodStart: new Date('2026-06-01Z'),
          periodEnd: new Date('2026-07-01Z'),
          paidAt: new Date('2026-06-01Z'),
        },
      ]);
      await expect(
        s.service.sendScheduledMessage('scheduled-id', at),
      ).resolves.toEqual(
        expect.objectContaining({ status: funded ? 'SENT' : 'CANCELED' }),
      );
      expect(s.evolutionGateway.sendText).toHaveBeenCalledTimes(funded ? 1 : 0);
    },
  );

  it.each([
    ['sends', { id: 'audio-message-id' }, ScheduledMessageStatus.SENT, 1],
    ['cancels', null, ScheduledMessageStatus.CANCELED, 0],
  ] as const)(
    '%s the audio-unavailable reply with reminders off depending on an owned inbound AUDIO',
    async (_name, source, status, sends) => {
      const subject = createSubject({
        dailyCoach: true,
        outreach: true,
        outreachSource: AUDIO_UNAVAILABLE_SOURCE,
        remindersEnabled: false,
      });
      Object.assign(subject.scheduledMessage.context, {
        audioSourceMessageId: 'audio-message-id',
      });
      subject.transaction.message.findFirst.mockResolvedValue(source);

      await expect(
        subject.service.sendScheduledMessage(
          'scheduled-id',
          new Date('2026-06-10T13:00:00.000Z'),
        ),
      ).resolves.toEqual(expect.objectContaining({ status }));

      expect(subject.transaction.message.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'audio-message-id',
            conversationId: 'conversation-id',
            direction: 'INBOUND',
            type: 'AUDIO',
            conversation: { userId: 'user-id', status: 'ACTIVE' },
          }),
        }),
      );
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(sends);
    },
  );

  it.each([
    ['keeps', false, ScheduledMessageStatus.SENT, 1],
    ['cancels', true, ScheduledMessageStatus.CANCELED, 0],
  ] as const)(
    '%s a due hydration reminder when the daily goal reached=%s',
    async (_name, reached, status, sends) => {
      const subject = createSubject({
        outreach: true,
        outreachSource: COACH_PROACTIVE_SOURCE,
      });
      Object.assign(subject.scheduledMessage.context, {
        intent: 'HYDRATION_CHECK',
      });
      const ledger = {
        hasMeal: jest.fn(),
        water: jest.fn(),
        hydrationGoalReached: jest.fn().mockResolvedValue(reached),
      };
      Reflect.set(subject.service, 'intakeLedger', ledger);
      const at = new Date('2026-06-10T13:00:00.000Z');

      await expect(
        subject.service.sendScheduledMessage('scheduled-id', at),
      ).resolves.toEqual(expect.objectContaining({ status }));

      expect(ledger.hydrationGoalReached).toHaveBeenCalledWith(
        'user-id',
        at,
        'America/Sao_Paulo',
      );
      // Any recorded water is no longer enough to silence the reminder.
      expect(ledger.water).not.toHaveBeenCalled();
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(sends);
    },
  );

  it.each([
    [
      'sends',
      { id: 'inbound-event-id' },
      { id: 'conversation-id' },
      ScheduledMessageStatus.SENT,
      1,
    ],
    [
      'cancels without the inbound event',
      null,
      { id: 'conversation-id' },
      ScheduledMessageStatus.CANCELED,
      0,
    ],
    [
      'cancels for a conversation the user does not own',
      { id: 'inbound-event-id' },
      null,
      ScheduledMessageStatus.CANCELED,
      0,
    ],
  ] as const)(
    '%s the unsupported-message reply with reminders off',
    async (_name, event, conversation, status, sends) => {
      const subject = createSubject({
        dailyCoach: true,
        outreach: true,
        outreachSource: UNSUPPORTED_MESSAGE_SOURCE,
        remindersEnabled: false,
      });
      Object.assign(subject.scheduledMessage.context, {
        unsupportedInstanceName: 'singulfit',
        unsupportedExternalMessageId: 'wamid-sticker',
      });
      subject.transaction.evolutionInboundEvent.findUnique.mockResolvedValue(
        event,
      );
      subject.transaction.conversation.findFirst.mockResolvedValue(
        conversation,
      );

      await expect(
        subject.service.sendScheduledMessage(
          'scheduled-id',
          new Date('2026-06-10T13:00:00.000Z'),
        ),
      ).resolves.toEqual(expect.objectContaining({ status }));

      expect(subject.transaction.conversation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'conversation-id',
            userId: 'user-id',
            status: 'ACTIVE',
          },
        }),
      );
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(sends);
    },
  );

  // B2 (22/10): notices tied to a customer turn are requested replies.
  it.each([
    ['sends', { id: 'source-id' }, ScheduledMessageStatus.SENT, 1],
    [
      'cancels for a turn it does not own',
      null,
      ScheduledMessageStatus.CANCELED,
      0,
    ],
  ] as const)(
    '%s the workout generation acknowledgement with reminders off',
    async (_name, source, status, sends) => {
      const subject = createSubject({
        dailyCoach: true,
        outreach: true,
        outreachSource: WORKOUT_GENERATION_ACK_SOURCE,
        remindersEnabled: false,
      });
      Object.assign(subject.scheduledMessage.context, {
        acknowledgedMessageId: 'source-id',
      });
      subject.transaction.message.findFirst.mockResolvedValue(source);
      await expect(
        subject.service.sendScheduledMessage(
          'scheduled-id',
          new Date('2026-06-10T13:00:00.000Z'),
        ),
      ).resolves.toEqual(expect.objectContaining({ status }));
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(sends);
    },
  );

  it.each([
    ['sends', { id: 'dead-event' }, ScheduledMessageStatus.SENT, 1],
    [
      'cancels without the dead event',
      null,
      ScheduledMessageStatus.CANCELED,
      0,
    ],
  ] as const)(
    '%s the terminated-turn notice with reminders off',
    async (_name, dead, status, sends) => {
      const subject = createSubject({
        dailyCoach: true,
        outreach: true,
        outreachSource: ORDERED_TURN_TERMINATED_SOURCE,
        remindersEnabled: false,
      });
      Object.assign(subject.scheduledMessage.context, {
        terminatedEventId: 'dead-event',
      });
      Object.assign(subject.transaction, {
        outboxEvent: {
          ...((subject.transaction as Record<string, unknown>)
            .outboxEvent as object),
          findFirst: jest.fn().mockResolvedValue(dead),
        },
      });
      await expect(
        subject.service.sendScheduledMessage(
          'scheduled-id',
          new Date('2026-06-10T13:00:00.000Z'),
        ),
      ).resolves.toEqual(expect.objectContaining({ status }));
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(sends);
    },
  );

  // B4 (23/10): requested replies never depend on the proactive DAILY_COACH
  // rule; REQUESTED_REPLY keeps its own switch and only carries validated
  // requested sources.
  it.each([
    ['sends', { id: 'source-id' }, ScheduledMessageStatus.SENT, 1],
    [
      'cancels for a turn it does not own',
      null,
      ScheduledMessageStatus.CANCELED,
      0,
    ],
  ] as const)(
    '%s a requested acknowledgement while DAILY_COACH is disabled',
    async (_name, source, status, sends) => {
      const subject = createSubject({
        dailyCoach: true,
        ruleEnabled: false,
        outreach: true,
        outreachSource: WORKOUT_GENERATION_ACK_SOURCE,
      });
      Object.assign(subject.scheduledMessage.context, {
        acknowledgedMessageId: 'source-id',
      });
      subject.transaction.message.findFirst.mockResolvedValue(source);
      await expect(
        subject.service.sendScheduledMessage(
          'scheduled-id',
          new Date('2026-06-10T13:00:00.000Z'),
        ),
      ).resolves.toEqual(expect.objectContaining({ status }));
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(sends);
    },
  );

  it.each([
    [
      'sends a validated command reply',
      'WHATSAPP_COACH_COMMAND',
      true,
      false,
      ScheduledMessageStatus.SENT,
      1,
    ],
    [
      'cancels a reminder source',
      COACH_PROACTIVE_SOURCE,
      true,
      true,
      ScheduledMessageStatus.CANCELED,
      0,
    ],
    [
      'cancels when the operator disabled it',
      'WHATSAPP_COACH_COMMAND',
      false,
      false,
      ScheduledMessageStatus.CANCELED,
      0,
    ],
  ] as const)(
    'REQUESTED_REPLY %s',
    async (_name, source, ruleEnabled, remindersEnabled, status, sends) => {
      const subject = createSubject({
        ruleCode: AUTOMATION_RULE_CODES.REQUESTED_REPLY,
        ruleEnabled,
        remindersEnabled,
        outreach: true,
        outreachSource: source,
      });
      Object.assign(subject.scheduledMessage.context, {
        sourceMessageId: 'source-id',
      });
      subject.transaction.message.findFirst.mockResolvedValue({
        id: 'source-id',
      });
      await expect(
        subject.service.sendScheduledMessage(
          'scheduled-id',
          new Date('2026-06-10T13:00:00.000Z'),
        ),
      ).resolves.toEqual(expect.objectContaining({ status }));
      expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(sends);
    },
  );

  it('cancels a stale renewal reminder after a new billing period is active', async () => {
    const subject = createSubject({
      subscriptionLifecycleNotice: true,
      subscriptionPeriodEnd: new Date('2026-07-13T12:00:00.000Z'),
    });

    await expect(
      subject.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00.000Z'),
      ),
    ).resolves.toEqual(
      expect.objectContaining({ status: ScheduledMessageStatus.CANCELED }),
    );
    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
  });

  it('defers controlled outreach until the user wake window', async () => {
    const subject = createSubject({ outreach: true });

    await subject.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-11T06:00:00.000Z'),
    );

    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
    expect(subject.transaction.scheduledMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ScheduledMessageStatus.PENDING,
          scheduledFor: new Date('2026-06-11T11:30:00.000Z'),
        }),
      }),
    );
  });

  it('defers a fourth controlled outreach to the next local day', async () => {
    const subject = createSubject({ outreach: true, sentToday: 3 });

    await subject.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00.000Z'),
    );

    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
    expect(subject.transaction.scheduledMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ScheduledMessageStatus.PENDING,
          scheduledFor: new Date('2026-06-11T11:30:00.000Z'),
        }),
      }),
    );
  });

  it.each([
    [
      'cancels',
      new Date('2026-06-09T12:00:00.000Z'),
      ScheduledMessageStatus.CANCELED,
    ],
    [
      'keeps',
      new Date('2026-06-10T12:00:00.000Z'),
      ScheduledMessageStatus.PENDING,
    ],
  ] as const)(
    '%s an outreach whose postponement crosses its 36 h relevance window (B2)',
    async (_name, createdAt, status) => {
      const subject = createSubject({ outreach: true, sentToday: 3 });
      const loaded =
        (await subject.transaction.scheduledMessage.findUnique()) as object;
      subject.transaction.scheduledMessage.findUnique.mockResolvedValue({
        ...loaded,
        createdAt,
      });
      await subject.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00.000Z'),
      );
      expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
      expect(subject.transaction.scheduledMessage.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status }),
        }),
      );
    },
  );

  it('shares the 180-minute cooldown across controlled outreach sources', async () => {
    const subject = createSubject({
      outreach: true,
      recentSentAt: new Date('2026-06-10T12:00:00.000Z'),
    });

    await subject.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00.000Z'),
    );

    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
    expect(subject.transaction.scheduledMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scheduledFor: new Date('2026-06-10T15:00:00.000Z'),
        }),
      }),
    );
  });

  it('serializes the per-user fence and reserves in-flight outreach', async () => {
    const subject = createSubject({ outreach: true, inFlight: true });

    await subject.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00.000Z'),
    );

    expect(subject.transaction.$queryRaw).toHaveBeenCalledTimes(2);
    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
    expect(subject.transaction.scheduledMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ScheduledMessageStatus.PENDING,
          scheduledFor: new Date('2026-06-10T16:00:00.000Z'),
        }),
      }),
    );
  });

  it('retries only local persistence after the provider accepted the send', async () => {
    const subject = createSubject();
    subject.prisma.scheduledMessage.updateMany
      .mockRejectedValueOnce(new Error('Banco temporariamente indisponível'))
      .mockResolvedValueOnce({ count: 1 });

    await subject.service.sendScheduledMessage(
      'scheduled-id',
      new Date('2026-06-10T13:00:00.000Z'),
    );

    expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(1);
    expect(subject.prisma.scheduledMessage.updateMany).toHaveBeenCalledTimes(2);
    expect(
      subject.prisma.scheduledMessage.updateMany.mock.calls[1]?.[0],
    ).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ScheduledMessageStatus.SENT,
          sentAt: expect.any(Date),
        }),
      }),
    );
  });

  it('cancels a deferred message when the user was deactivated', async () => {
    const subject = createSubject({ outreach: true, isActive: false });

    await expect(
      subject.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00.000Z'),
      ),
    ).resolves.toEqual(
      expect.objectContaining({ status: ScheduledMessageStatus.CANCELED }),
    );
    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
  });

  it('persists a failed status when Evolution rejects the message', async () => {
    const subject = createSubject({
      gatewayFailure: true,
    });

    await expect(
      subject.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00.000Z'),
      ),
    ).rejects.toThrow('Evolution indisponível');
    expect(subject.prisma.scheduledMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ScheduledMessageStatus.FAILED,
        }),
      }),
    );
  });

  it('cancels a due message when the subscription is no longer eligible', async () => {
    const subject = createSubject({
      subscriptionStatus: null,
    });

    await expect(
      subject.service.sendScheduledMessage(
        'scheduled-id',
        new Date('2026-06-10T13:00:00.000Z'),
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        status: ScheduledMessageStatus.CANCELED,
      }),
    );
    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
  });

  it('materializes contextual retention rules and sends through Evolution', async () => {
    const subject = createSubject();
    subject.prisma.user.findMany.mockResolvedValue([{ id: 'user-id' }]);
    subject.prisma.automationRule.findUnique.mockImplementation(
      ({ where }: { where: { code: string } }) =>
        Promise.resolve({
          ...subject.rule,
          code: where.code,
        }),
    );
    const at = new Date('2026-06-10T16:00:00.000Z');

    await subject.service.dispatchDue(at);

    expect(subject.coachIntelligence.recalculateUser).toHaveBeenCalledWith(
      'user-id',
      at,
    );
    expect(
      subject.behavioralIntelligence.preferredScheduleHour,
    ).toHaveBeenCalledWith('user-id', at);
    expect(subject.coachService.generateContent).toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.DAILY_COACH,
      new Date('2026-06-10T09:00:00.000Z'),
    );
    expect(subject.coachService.generateContent).toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.WEEKLY_REVIEW,
      new Date('2026-06-08T09:00:00.000Z'),
    );
    expect(subject.coachService.generateContent).toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.MONTHLY_REVIEW,
      new Date('2026-06-01T09:00:00.000Z'),
    );
    expect(subject.coachService.generateContent).toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.REENGAGEMENT,
      new Date('2026-06-10T09:00:00.000Z'),
    );
    expect(subject.evolutionGateway.sendText).toHaveBeenCalledTimes(1);
  });

  it('spaces daily coach and reengagement when message fatigue is active', async () => {
    const subject = createSubject({ canSendCoachMessage: false });
    subject.prisma.user.findMany.mockResolvedValue([{ id: 'user-id' }]);
    subject.prisma.automationRule.findUnique.mockImplementation(
      ({ where }: { where: { code: string } }) =>
        Promise.resolve({
          ...subject.rule,
          code: where.code,
        }),
    );

    await subject.service.dispatchDue(new Date('2026-06-10T16:00:00.000Z'));

    expect(subject.coachService.generateContent).not.toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.DAILY_COACH,
      expect.any(Date),
    );
    expect(subject.coachService.generateContent).not.toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.REENGAGEMENT,
      expect.any(Date),
    );
    expect(subject.coachService.generateContent).toHaveBeenCalledWith(
      'user-id',
      AUTOMATION_RULE_CODES.WEEKLY_REVIEW,
      expect.any(Date),
    );
  });

  it('materializes an exact proactive slot once and publishes one event without sending', async () => {
    const subject = createSubject();
    const automationPreference = subject.preferences;
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: { timezone: 'America/Sao_Paulo' },
        automationPreference,
      },
    ]);
    subject.prisma.scheduledMessage.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'scheduled-id' });
    subject.prisma.automationRule.findUnique.mockResolvedValue({
      ...subject.rule,
      code: AUTOMATION_RULE_CODES.HYDRATION_REMINDER,
    });
    const at = new Date('2026-08-18T11:00:00.000Z');

    await expect(subject.service.materializeDueMessages(at)).resolves.toEqual({
      scanned: 1,
      materialized: 1,
    });
    await expect(subject.service.materializeDueMessages(at)).resolves.toEqual({
      scanned: 1,
      materialized: 0,
    });

    expect(subject.coachService.generateProactiveContent).toHaveBeenCalledTimes(
      1,
    );
    expect(subject.eventBus.publish).toHaveBeenCalledTimes(1);
    expect(subject.eventBus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'AUTOMATION_TRIGGERED',
        payload: expect.objectContaining({
          source: 'COACH_PROACTIVE_V1',
          intent: 'HYDRATION_CHECK',
          slotKey: 'HYDRATION_MORNING',
        }),
      }),
      subject.transaction,
    );
    expect(subject.transaction.coachMessage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          context: expect.objectContaining({
            source: 'COACH_PROACTIVE_V1',
            workoutPlanId: 'workout-plan-id',
            workoutSessionSequence: 2,
          }),
        }),
      }),
    );
    expect(subject.transaction.scheduledMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: 'conversation-id',
          coachMessageId: 'coach-message-id',
          responseExpiresAt: new Date('2026-08-19T11:30:00.000Z'),
          context: expect.objectContaining({
            source: 'COACH_PROACTIVE_V1',
            workoutPlanId: 'workout-plan-id',
          }),
        }),
      }),
    );
    expect(subject.evolutionGateway.sendText).not.toHaveBeenCalled();
    expect(
      subject.coachIntelligence.getExperienceSignals,
    ).not.toHaveBeenCalled();
  });

  it('enforces the daily cap before realization', async () => {
    const subject = createSubject();
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: { timezone: 'America/Sao_Paulo' },
        automationPreference: subject.preferences,
      },
    ]);
    subject.prisma.coachMessage.findMany.mockResolvedValue([
      { context: { source: 'COACH_PROACTIVE_V1' } },
      { context: { source: 'COACH_PROACTIVE_V1' } },
      { context: { source: 'COACH_PROACTIVE_V1' } },
    ]);

    await subject.service.materializeDueMessages(
      new Date('2026-08-18T13:00:00.000Z'),
    );

    expect(
      subject.coachService.generateProactiveContent,
    ).not.toHaveBeenCalled();
    expect(subject.eventBus.publish).not.toHaveBeenCalled();
  });

  it('does not persist or publish a workout slot without calendar evidence', async () => {
    const subject = createSubject();
    const scheduledFor = new Date('2026-08-18T22:00:00.000Z');
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: { timezone: 'America/Sao_Paulo' },
        automationPreference: subject.preferences,
      },
    ]);
    subject.coachService.generateProactiveContent.mockResolvedValueOnce(null);
    Reflect.set(subject.service, 'proactiveSchedule', {
      materializableSlots: jest.fn().mockReturnValue([
        {
          intent: 'WORKOUT_CHECK',
          slotKey: 'WORKOUT',
          ruleCode: AUTOMATION_RULE_CODES.DAILY_WORKOUT,
          scheduledFor,
          localTime: '19:00',
        },
      ]),
      localDayRange: jest.fn().mockReturnValue({
        start: new Date('2026-08-18T03:00:00.000Z'),
        end: new Date('2026-08-19T03:00:00.000Z'),
      }),
    });

    await expect(
      subject.service.materializeDueMessages(scheduledFor),
    ).resolves.toEqual({ scanned: 1, materialized: 0 });
    expect(subject.transaction.coachMessage.upsert).not.toHaveBeenCalled();
    expect(subject.transaction.scheduledMessage.create).not.toHaveBeenCalled();
    expect(subject.eventBus.publish).not.toHaveBeenCalled();
  });

  it.each([
    [
      'lunch, hydration and workout',
      [
        [
          'LUNCH_CHECK',
          'LUNCH',
          '2026-08-18T15:45:00.000Z',
          AUTOMATION_RULE_CODES.MEAL_REMINDER,
        ],
        [
          'HYDRATION_CHECK',
          'HYDRATION_AFTERNOON',
          '2026-08-18T18:45:00.000Z',
          AUTOMATION_RULE_CODES.HYDRATION_REMINDER,
        ],
        [
          'WORKOUT_CHECK',
          'WORKOUT',
          '2026-08-18T22:00:00.000Z',
          AUTOMATION_RULE_CODES.DAILY_WORKOUT,
        ],
      ],
      3,
    ],
    [
      'two hydration slots',
      [
        [
          'HYDRATION_CHECK',
          'HYDRATION_MORNING',
          '2026-08-18T13:30:00.000Z',
          AUTOMATION_RULE_CODES.HYDRATION_REMINDER,
        ],
        [
          'HYDRATION_CHECK',
          'HYDRATION_AFTERNOON',
          '2026-08-18T18:30:00.000Z',
          AUTOMATION_RULE_CODES.HYDRATION_REMINDER,
        ],
      ],
      2,
    ],
  ] as const)(
    'allows %s with exact-slot dedupe',
    async (_name, definitions, expectedCount) => {
      const subject = createSubject();
      subject.prisma.user.findMany.mockResolvedValue([
        {
          id: 'user-id',
          preferences: { timezone: 'America/Sao_Paulo' },
          automationPreference: subject.preferences,
        },
      ]);
      subject.prisma.automationRule.findUnique.mockImplementation(
        ({ where }: { where: { code: string } }) =>
          Promise.resolve({ ...subject.rule, code: where.code }),
      );
      const slots = definitions.map(
        ([intent, slotKey, scheduledFor, ruleCode]) => ({
          intent,
          slotKey,
          ruleCode,
          scheduledFor: new Date(scheduledFor),
          localTime: '12:00',
        }),
      );
      Reflect.set(subject.service, 'proactiveSchedule', {
        materializableSlots: jest.fn().mockReturnValue(slots),
        localDayRange: jest.fn().mockReturnValue({
          start: new Date('2026-08-18T03:00:00.000Z'),
          end: new Date('2026-08-19T03:00:00.000Z'),
        }),
      });

      await expect(
        subject.service.materializeDueMessages(
          new Date('2026-08-18T15:00:00.000Z'),
        ),
      ).resolves.toEqual({ scanned: 1, materialized: expectedCount });

      expect(subject.transaction.scheduledMessage.create).toHaveBeenCalledTimes(
        expectedCount,
      );
      expect(subject.eventBus.publish).toHaveBeenCalledTimes(expectedCount);
    },
  );

  it('keeps GOOD_MORNING materializable when hydration reminders are disabled', async () => {
    const subject = createSubject();
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: {
          timezone: 'America/Sao_Paulo',
          preferredWakeUpTime: '08:00',
          preferredSleepTime: '23:00',
        },
        automationPreference: {
          ...subject.preferences,
          hydrationReminderEnabled: false,
        },
      },
    ]);

    await expect(
      subject.service.materializeDueMessages(
        new Date('2026-08-16T11:00:00.000Z'),
      ),
    ).resolves.toEqual({ scanned: 1, materialized: 1 });

    expect(subject.coachService.generateProactiveContent).toHaveBeenCalledWith(
      'user-id',
      expect.objectContaining({
        intent: 'GOOD_MORNING',
        ruleCode: AUTOMATION_RULE_CODES.GOOD_MORNING,
      }),
    );
    expect(subject.eventBus.publish).toHaveBeenCalledTimes(1);
    expect(
      subject.coachService.generateProactiveContent.mock.calls.some(
        ([, slot]) => slot.intent === 'HYDRATION_CHECK',
      ),
    ).toBe(false);
  });

  it.each([
    ['master', { remindersEnabled: false }],
    ['hydration', { hydrationReminderEnabled: false }],
  ] as const)(
    'honors the %s proactive preference gate',
    async (_name, override) => {
      const subject = createSubject();
      subject.prisma.user.findMany.mockResolvedValue([
        {
          id: 'user-id',
          preferences: { timezone: 'America/Sao_Paulo' },
          automationPreference: { ...subject.preferences, ...override },
        },
      ]);

      await subject.service.materializeDueMessages(
        new Date('2026-08-18T11:00:00.000Z'),
      );

      expect(
        subject.coachService.generateProactiveContent,
      ).not.toHaveBeenCalled();
      expect(subject.eventBus.publish).not.toHaveBeenCalled();
    },
  );

  it('paginates eligible users without repeatedly scanning the first batch', async () => {
    const subject = createSubject({ canSendCoachMessage: false });
    const users = Array.from({ length: 100 }, (_, index) => ({
      id: `user-${String(index).padStart(3, '0')}`,
      preferences: { timezone: 'America/Sao_Paulo' },
      automationPreference: subject.preferences,
    }));
    subject.prisma.user.findMany
      .mockResolvedValueOnce(users)
      .mockResolvedValueOnce([]);
    Reflect.set(subject.service, 'proactiveSchedule', {
      materializableSlots: jest.fn().mockReturnValue([]),
      localDayRange: jest.fn().mockReturnValue({
        start: new Date('2026-08-18T03:00:00.000Z'),
        end: new Date('2026-08-19T03:00:00.000Z'),
      }),
    });

    await expect(
      subject.service.materializeDueMessages(
        new Date('2026-08-18T14:00:00.000Z'),
      ),
    ).resolves.toEqual({ scanned: 100, materialized: 0 });

    expect(subject.prisma.user.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        cursor: { id: 'user-099' },
        skip: 1,
      }),
    );
    expect(
      subject.coachIntelligence.getExperienceSignals,
    ).not.toHaveBeenCalled();
  });

  it('ignores a recent reactive outbound for proactive cooldown ownership', async () => {
    const subject = createSubject();
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: { timezone: 'America/Sao_Paulo' },
        automationPreference: subject.preferences,
      },
    ]);
    subject.prisma.coachMessage.findMany.mockResolvedValue([
      {
        context: { source: 'WHATSAPP_COACH_COMMAND' },
        scheduledFor: new Date('2026-08-18T13:00:00.000Z'),
      },
    ]);

    await expect(
      subject.service.materializeDueMessages(
        new Date('2026-08-18T11:00:00.000Z'),
      ),
    ).resolves.toEqual({ scanned: 1, materialized: 1 });
  });

  it('blocks a proactive contact 179 minutes after the previous proactive', async () => {
    const subject = createSubject();
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: { timezone: 'America/Sao_Paulo' },
        automationPreference: subject.preferences,
      },
    ]);
    subject.prisma.coachMessage.findMany.mockResolvedValue([
      {
        context: { source: 'COACH_PROACTIVE_V1' },
        scheduledFor: new Date('2026-08-18T08:31:00.000Z'),
      },
    ]);

    await expect(
      subject.service.materializeDueMessages(
        new Date('2026-08-18T11:00:00.000Z'),
      ),
    ).resolves.toEqual({ scanned: 1, materialized: 0 });
    expect(
      subject.coachService.generateProactiveContent,
    ).not.toHaveBeenCalled();
  });

  it('allows a proactive contact at the exact 180-minute boundary', async () => {
    const subject = createSubject();
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: { timezone: 'America/Sao_Paulo' },
        automationPreference: subject.preferences,
      },
    ]);
    subject.prisma.coachMessage.findMany.mockResolvedValue([
      {
        context: { source: 'COACH_PROACTIVE_V1' },
        scheduledFor: new Date('2026-08-18T08:30:00.000Z'),
      },
    ]);

    await expect(
      subject.service.materializeDueMessages(
        new Date('2026-08-18T11:00:00.000Z'),
      ),
    ).resolves.toEqual({ scanned: 1, materialized: 1 });
    expect(COACH_PROACTIVE_MIN_GAP_MINUTES).toBe(180);
  });

  it('does not materialize proactive outreach without entitlement', async () => {
    const subject = createSubject({ subscriptionStatus: null });
    subject.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-id',
        preferences: { timezone: 'America/Sao_Paulo' },
        automationPreference: subject.preferences,
      },
    ]);

    await expect(
      subject.service.materializeDueMessages(
        new Date('2026-08-18T14:00:00.000Z'),
      ),
    ).resolves.toEqual({ scanned: 1, materialized: 0 });
    expect(
      subject.coachService.generateProactiveContent,
    ).not.toHaveBeenCalled();
  });
});
