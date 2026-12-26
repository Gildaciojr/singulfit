import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CoachWeeklySnapshotService,
  weeklyReportEnabled,
} from './coach-weekly-snapshot.service';
import { NutritionIntakeLedgerService } from '../nutrition/nutrition-intake-ledger.service';
import {
  CoachProfileAcquisitionCycleStatus,
  ChurnRiskLevel,
  Prisma,
  ScheduledMessageStatus,
  SubscriptionStatus,
} from '@prisma/client';
import { AUDIO_UNAVAILABLE_SOURCE } from '../audio/audio-notice.constants';
import { UNSUPPORTED_MESSAGE_SOURCE } from '../evolution/unsupported-message.policy';
import { ORDERED_TURN_TERMINATED_SOURCE } from '../event-bus/ordered-turn-termination';
import { WORKOUT_GENERATION_ACK_SOURCE } from './workout-generation-acknowledgement';
import {
  EvolutionGateway,
  EvolutionSendError,
} from '../evolution/evolution.gateway';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { SubscriptionAccessService } from '../subscriptions/subscription-access.service';
import {
  activationCycleReference,
  fundedActivationCycle,
  SubscriptionActivationCycle,
} from '../subscriptions/subscription-activation-cycle.policy';
import {
  AUTOMATION_RULE_CODES,
  AutomationRuleCode,
} from './automation.constants';
import { REQUESTED_DELIVERY_RULE_CODES } from './requested-delivery-rule';
import { CoachService } from './coach.service';
import { UpdateAutomationPreferencesDto } from './dto/update-automation-preferences.dto';
import { EventBusService } from '../event-bus/event-bus.service';
import { INTERNAL_EVENT } from '../event-bus/event-bus.constants';
import { CoachIntelligenceService } from './coach-intelligence.service';
import { BehavioralIntelligenceService } from '../behavior/behavioral-intelligence.service';
import {
  COACH_PROACTIVE_DAILY_CAP,
  CoachProactiveSchedulePolicy,
} from './coach-proactive-schedule.policy';
import {
  COACH_PROACTIVE_MIN_GAP_MINUTES,
  COACH_PROACTIVE_SOURCE,
  COACH_PROACTIVE_RESPONSE_WINDOW_HOURS,
  type CoachProactivePreferences,
  type CoachProactiveSlot,
} from './coach-proactive.contract';

const AUTOMATION_CODES = new Set<string>(Object.values(AUTOMATION_RULE_CODES));
export { COACH_PROACTIVE_RESPONSE_WINDOW_HOURS } from './coach-proactive.contract';
export const COACH_RETENTION_SOURCE = 'COACH_RETENTION_V1';

export const CONTROLLED_OUTREACH_SOURCES = Object.freeze([
  COACH_PROACTIVE_SOURCE,
  COACH_RETENTION_SOURCE,
]);

type ScheduledMessageWithRule = Prisma.ScheduledMessageGetPayload<{
  include: {
    automationRule: true;
  };
}>;

/** A proactive/retention send postponed beyond this age is no longer relevant. */
export const CONTROLLED_OUTREACH_MAX_DEFERRAL_MS = 36 * 60 * 60 * 1_000;

@Injectable()
export class AutomationService {
  private readonly logger = new Logger(AutomationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly coachService: CoachService,
    private readonly evolutionGateway: EvolutionGateway,
    private readonly subscriptionAccessService: SubscriptionAccessService,
    private readonly eventBus: EventBusService,
    private readonly coachIntelligence: CoachIntelligenceService,
    private readonly behavioralIntelligence: BehavioralIntelligenceService,
    private readonly proactiveSchedule: CoachProactiveSchedulePolicy,
    @Optional() private readonly weeklySnapshots?: CoachWeeklySnapshotService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly intakeLedger?: NutritionIntakeLedgerService,
  ) {}

  async materializeDueMessages(at = new Date()): Promise<{
    readonly scanned: number;
    readonly materialized: number;
  }> {
    const batchSize = 100;
    let cursor: string | undefined;
    let scanned = 0;
    let materialized = 0;
    while (true) {
      const users = await this.prisma.user.findMany({
        where: {
          isActive: true,
          automationPreference: { is: { remindersEnabled: true } },
        },
        select: {
          id: true,
          preferences: true,
          automationPreference: true,
        },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (users.length === 0) {
        return Object.freeze({ scanned, materialized });
      }
      scanned += users.length;
      for (const user of users) {
        const automation = user.automationPreference;
        if (!automation?.remindersEnabled) continue;
        try {
          await this.subscriptionAccessService.requireAccess(user.id, at);
          const slots = this.proactiveSchedule.materializableSlots(
            at,
            user.preferences ?? {},
          );
          const range = this.proactiveSchedule.localDayRange(
            at,
            user.preferences?.timezone,
          );
          let dailyCount = await this.proactiveCountInPeriod(
            user.id,
            range.start,
            range.end,
          );
          for (const slot of slots) {
            if (dailyCount >= COACH_PROACTIVE_DAILY_CAP) break;
            if (!this.isRuleEnabled(slot.ruleCode, automation)) continue;
            if (await this.hasProactiveCooldownConflict(user.id, slot)) {
              continue;
            }
            if (await this.materializeProactiveSlot(user.id, slot)) {
              materialized += 1;
              dailyCount += 1;
            }
          }
        } catch {
          // Falha isolada, falta de acesso ou contexto não bloqueia os demais usuários.
        }
      }
      if (users.length < batchSize) {
        return Object.freeze({ scanned, materialized });
      }
      cursor = users.at(-1)?.id;
    }
  }

  async getPreferences(userId: string) {
    await this.subscriptionsService.getProfileSubscription(userId);

    return this.getOrCreatePreferences(userId);
  }

  async updatePreferences(
    userId: string,
    data: UpdateAutomationPreferencesDto,
  ) {
    await this.subscriptionsService.getProfileSubscription(userId);

    if (Object.keys(data).length === 0) {
      throw new BadRequestException(
        'Informe ao menos uma preferência de automação',
      );
    }

    const preferences = await this.prisma.userAutomationPreference.upsert({
      where: {
        userId,
      },
      update: data,
      create: {
        userId,
        ...data,
      },
    });
    const disabledCodes = this.disabledCodes(preferences);

    if (!preferences.remindersEnabled) {
      await this.prisma.scheduledMessage.updateMany({
        where: {
          userId,
          status: ScheduledMessageStatus.PENDING,
          automationRule: {
            code: { not: AUTOMATION_RULE_CODES.SUBSCRIPTION_LIFECYCLE },
          },
        },
        data: {
          status: ScheduledMessageStatus.CANCELED,
        },
      });
    } else if (disabledCodes.length > 0) {
      await this.prisma.scheduledMessage.updateMany({
        where: {
          userId,
          status: ScheduledMessageStatus.PENDING,
          automationRule: {
            code: {
              in: disabledCodes,
            },
          },
        },
        data: {
          status: ScheduledMessageStatus.CANCELED,
        },
      });
    }

    return preferences;
  }

  async getAutomations(userId: string) {
    await this.subscriptionsService.getProfileSubscription(userId);
    const [preferences, rules, scheduledMessages] = await Promise.all([
      this.getOrCreatePreferences(userId),
      this.prisma.automationRule.findMany({
        orderBy: {
          code: 'asc',
        },
      }),
      this.prisma.scheduledMessage.findMany({
        where: {
          userId,
        },
        include: {
          automationRule: true,
        },
        orderBy: [
          {
            scheduledFor: 'desc',
          },
          {
            id: 'desc',
          },
        ],
        take: 100,
      }),
    ]);

    return {
      preferences,
      // REQUESTED_REPLY is an internal delivery channel, not a user option.
      rules: rules
        .filter((rule) => rule.code !== AUTOMATION_RULE_CODES.REQUESTED_REPLY)
        .map((rule) => ({
          ...rule,
          enabledForUser:
            rule.enabled &&
            this.isRuleEnabled(rule.code as AutomationRuleCode, preferences),
        })),
      scheduledMessages,
    };
  }

  async scheduleMessage(
    userId: string,
    ruleCode: AutomationRuleCode,
    scheduledFor: Date,
  ) {
    if (
      this.weeklySnapshots &&
      (ruleCode === AUTOMATION_RULE_CODES.WEEKLY_SUMMARY ||
        ruleCode === AUTOMATION_RULE_CODES.WEEKLY_REVIEW)
    ) {
      const result = await this.materializeWeeklySummary(
        userId,
        new Date(Math.min(scheduledFor.getTime(), Date.now())),
      );
      if (!result)
        throw new ForbiddenException(
          'Weekly summary is not due or not eligible',
        );
      return result;
    }
    await this.subscriptionsService.getProfileSubscription(userId);

    if (
      !AUTOMATION_CODES.has(ruleCode) ||
      ruleCode === AUTOMATION_RULE_CODES.REQUESTED_REPLY ||
      Number.isNaN(scheduledFor.getTime())
    ) {
      throw new BadRequestException('Regra ou horário de automação inválido');
    }

    const [preferences, rule] = await Promise.all([
      this.getOrCreatePreferences(userId),
      this.prisma.automationRule.findUnique({
        where: {
          code: ruleCode,
        },
      }),
    ]);

    if (!rule || !rule.enabled) {
      throw new NotFoundException('Regra de automação indisponível');
    }

    if (!this.isRuleEnabled(ruleCode, preferences)) {
      throw new ForbiddenException(
        'As preferências do usuário desabilitam esta automação',
      );
    }

    const content = await this.coachService.generateContent(
      userId,
      ruleCode,
      scheduledFor,
    );

    return this.prisma.$transaction(async (transaction) => {
      const scheduledMessage = await transaction.scheduledMessage.upsert({
        where: {
          userId_automationRuleId_scheduledFor: {
            userId,
            automationRuleId: rule.id,
            scheduledFor,
          },
        },
        update: {},
        create: {
          userId,
          automationRuleId: rule.id,
          scheduledFor,
          content,
          context: { source: COACH_RETENTION_SOURCE, ruleCode },
        },
        include: {
          automationRule: true,
        },
      });

      await this.eventBus.publish(
        {
          eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
          aggregateType: 'SCHEDULED_MESSAGE',
          aggregateId: scheduledMessage.id,
          payload: {
            scheduledMessageId: scheduledMessage.id,
            userId,
            automationRuleId: rule.id,
            ruleCode,
          },
          availableAt: scheduledFor,
        },
        transaction,
      );

      return scheduledMessage;
    });
  }

  async scheduleOnboardingKickoff(userId: string, scheduledFor: Date) {
    await this.subscriptionsService.getProfileSubscription(userId);

    if (Number.isNaN(scheduledFor.getTime())) {
      throw new BadRequestException('Horário de automação inválido');
    }

    const [preferences, rule] = await Promise.all([
      this.getOrCreatePreferences(userId),
      this.prisma.automationRule.findUnique({
        where: {
          code: AUTOMATION_RULE_CODES.DAILY_COACH,
        },
      }),
    ]);

    if (!rule || !rule.enabled) {
      throw new NotFoundException('Regra de automação indisponível');
    }

    if (!this.isRuleEnabled(AUTOMATION_RULE_CODES.DAILY_COACH, preferences)) {
      throw new ForbiddenException(
        'As preferências do usuário desabilitam esta automação',
      );
    }

    try {
      await this.coachIntelligence.recalculateUser(userId, scheduledFor);
    } catch (error: unknown) {
      this.logger.warn(
        `Recalculo do coach pós-onboarding falhou para o usuário ${userId}`,
        error instanceof Error ? error.stack : undefined,
      );
    }

    const content = await this.coachService.generateOnboardingKickoff(userId);

    return this.prisma.$transaction(async (transaction) => {
      const scheduledMessage = await transaction.scheduledMessage.upsert({
        where: {
          userId_automationRuleId_scheduledFor: {
            userId,
            automationRuleId: rule.id,
            scheduledFor,
          },
        },
        update: {},
        create: {
          userId,
          automationRuleId: rule.id,
          scheduledFor,
          content,
        },
        include: {
          automationRule: true,
        },
      });

      await this.eventBus.publish(
        {
          eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
          aggregateType: 'SCHEDULED_MESSAGE',
          aggregateId: scheduledMessage.id,
          payload: {
            scheduledMessageId: scheduledMessage.id,
            userId,
            automationRuleId: rule.id,
            ruleCode: AUTOMATION_RULE_CODES.DAILY_COACH,
            source: 'ONBOARDING_COMPLETED',
          },
          availableAt: scheduledFor,
        },
        transaction,
      );

      return scheduledMessage;
    });
  }

  async scheduleSubscriptionNotice(input: {
    userId: string;
    noticeKey: string;
    content: string;
    scheduledFor: Date;
    availableAt?: Date;
    activationCycle?: SubscriptionActivationCycle;
  }) {
    if (
      !input.noticeKey.trim() ||
      !input.content.trim() ||
      Number.isNaN(input.scheduledFor.getTime())
    ) {
      throw new BadRequestException('Aviso de assinatura inválido');
    }

    return this.prisma.$transaction(async (transaction) => {
      await transaction.userAutomationPreference.upsert({
        where: { userId: input.userId },
        update: {},
        create: { userId: input.userId },
      });
      const rule = await transaction.automationRule.upsert({
        where: { code: AUTOMATION_RULE_CODES.SUBSCRIPTION_LIFECYCLE },
        update: {},
        create: {
          code: AUTOMATION_RULE_CODES.SUBSCRIPTION_LIFECYCLE,
          name: 'Ciclo da assinatura',
        },
      });
      const coachMessage = await transaction.coachMessage.upsert({
        where: {
          idempotencyKey: `subscription:${input.userId}:${input.noticeKey}`,
        },
        update: {},
        create: {
          userId: input.userId,
          type: 'FOLLOW_UP',
          idempotencyKey: `subscription:${input.userId}:${input.noticeKey}`,
          content: input.content,
          context: {
            source: 'SUBSCRIPTION_LIFECYCLE',
            noticeKey: input.noticeKey,
            ...(input.activationCycle
              ? { activationCycle: { ...input.activationCycle } }
              : {}),
          },
          scheduledFor: input.scheduledFor,
        },
      });
      const scheduledMessage = await transaction.scheduledMessage.upsert({
        where: {
          userId_automationRuleId_scheduledFor: {
            userId: input.userId,
            automationRuleId: rule.id,
            scheduledFor: input.scheduledFor,
          },
        },
        update: {},
        create: {
          userId: input.userId,
          automationRuleId: rule.id,
          scheduledFor: input.scheduledFor,
          content: coachMessage.content,
          context: {
            source: 'SUBSCRIPTION_LIFECYCLE',
            noticeKey: input.noticeKey,
            ...(input.activationCycle
              ? { activationCycle: { ...input.activationCycle } }
              : {}),
          },
        },
        include: { automationRule: true },
      });

      await this.eventBus.publish(
        {
          eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
          aggregateType: 'SCHEDULED_MESSAGE',
          aggregateId: scheduledMessage.id,
          payload: {
            scheduledMessageId: scheduledMessage.id,
            userId: input.userId,
            automationRuleId: rule.id,
            ruleCode: AUTOMATION_RULE_CODES.SUBSCRIPTION_LIFECYCLE,
            noticeKey: input.noticeKey,
          },
          availableAt: input.availableAt ?? input.scheduledFor,
        },
        transaction,
      );

      return scheduledMessage;
    });
  }

  async dispatchDue(at = new Date(), limit = 100) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new BadRequestException('Limite de despacho inválido');
    }

    await this.materializeRetentionMessages(at);

    const dueMessages = await this.prisma.scheduledMessage.findMany({
      where: {
        OR: [
          {
            status: ScheduledMessageStatus.PENDING,
            scheduledFor: {
              lte: at,
            },
          },
          {
            status: ScheduledMessageStatus.SENDING,
            leaseExpiresAt: {
              lte: at,
            },
          },
        ],
      },
      orderBy: [
        {
          scheduledFor: 'asc',
        },
        {
          id: 'asc',
        },
      ],
      take: limit,
      select: {
        id: true,
      },
    });
    const results: ScheduledMessageWithRule[] = [];

    for (const message of dueMessages) {
      try {
        results.push(await this.sendScheduledMessage(message.id, at));
      } catch {
        results.push(
          await this.prisma.scheduledMessage.findUniqueOrThrow({
            where: {
              id: message.id,
            },
            include: {
              automationRule: true,
            },
          }),
        );
      }
    }

    return results;
  }

  async sendScheduledMessage(
    scheduledMessageId: string,
    at = new Date(),
  ): Promise<ScheduledMessageWithRule> {
    const claimed = await this.prisma.$transaction(
      async (transaction) => {
        await transaction.$queryRaw`
          WITH advisory_lock AS (
            SELECT pg_advisory_xact_lock(hashtext(${`scheduled-message:${scheduledMessageId}`}))
          )
          SELECT true AS "locked"
          FROM advisory_lock
        `;

        const current = await transaction.scheduledMessage.findUnique({
          where: {
            id: scheduledMessageId,
          },
          include: {
            automationRule: true,
            user: {
              select: {
                isActive: true,
                phone: true,
                phoneE164: true,
                preferences: true,
              },
            },
          },
        });

        if (!current) {
          throw new NotFoundException('Mensagem agendada não encontrada');
        }

        if (
          current.status === ScheduledMessageStatus.SENT ||
          current.status === ScheduledMessageStatus.CANCELED
        ) {
          return {
            shouldSend: false as const,
            message: current,
          };
        }

        const protectWorkout = this.isRequestedWorkout(current.context);
        if (
          protectWorkout &&
          current.status === ScheduledMessageStatus.SENDING &&
          current.leaseExpiresAt &&
          current.leaseExpiresAt <= at &&
          typeof current.context === 'object' &&
          current.context !== null &&
          !Array.isArray(current.context) &&
          typeof current.context.deliveryReference === 'string'
        ) {
          const nextCheck = new Date(at.getTime() + 120_000);
          await transaction.scheduledMessage.update({
            where: { id: current.id },
            data: { leaseExpiresAt: nextCheck },
          });
          return {
            shouldSend: false as const,
            lookupReference: current.context.deliveryReference,
            message: { ...current, leaseExpiresAt: nextCheck },
          };
        }
        if (
          current.status === ScheduledMessageStatus.SENDING &&
          (protectWorkout ||
            (current.leaseExpiresAt && current.leaseExpiresAt > at))
        ) {
          return {
            shouldSend: false as const,
            message: current,
          };
        }

        const context = current.context;
        if (
          typeof context === 'object' &&
          context !== null &&
          !Array.isArray(context) &&
          (context.deliveryMode === 'ORDERED_COACH_RESPONSE_BATCH' ||
            (context.source === 'WHATSAPP_COACH_COMMAND' &&
              typeof context.partCount === 'number' &&
              context.partCount > 1))
        ) {
          if (
            typeof context.partIndex !== 'number' ||
            !Number.isInteger(context.partIndex) ||
            context.partIndex < 0 ||
            typeof context.partCount !== 'number' ||
            !Number.isInteger(context.partCount) ||
            context.partCount < 1 ||
            context.partIndex >= context.partCount ||
            typeof context.sourceMessageId !== 'string' ||
            !context.sourceMessageId.trim()
          )
            throw new BadRequestException(
              'Contexto de entrega do coach inválido',
            );
          if (context.partIndex > 0) {
            const predecessors = await transaction.scheduledMessage.findMany({
              where: {
                userId: current.userId,
                automationRuleId: current.automationRuleId,
                AND: [
                  {
                    context: {
                      path: ['sourceMessageId'],
                      equals: context.sourceMessageId,
                    },
                  },
                  { context: { path: ['partIndex'], lt: context.partIndex } },
                ],
              },
              select: { status: true, context: true },
            });
            if (
              predecessors.length !== context.partIndex ||
              predecessors.some(
                (part) => part.status !== ScheduledMessageStatus.SENT,
              )
            )
              return { shouldSend: false as const, message: current };
          }
        }

        // Only the new factual weekly result is gated; legacy notices are unaffected.
        // Keep blocked pending reports intact so an authorized rollout can resume them.
        if (
          current.context &&
          typeof current.context === 'object' &&
          !Array.isArray(current.context) &&
          typeof current.context.weeklyKey === 'string' &&
          current.context.weeklyKey.startsWith('coach-weekly-v1:') &&
          !this.weeklyEnabled(current.userId)
        ) {
          return { shouldSend: false as const, message: current };
        }

        if (current.scheduledFor > at) {
          throw new BadRequestException(
            'Mensagem ainda não atingiu o horário agendado',
          );
        }

        const preferences =
          await transaction.userAutomationPreference.findUnique({
            where: {
              userId: current.userId,
            },
          });

        const subscriptionLifecycleNotice =
          current.automationRule.code ===
          AUTOMATION_RULE_CODES.SUBSCRIPTION_LIFECYCLE;

        const lifecycleNoticeIsCurrent = subscriptionLifecycleNotice
          ? await this.isSubscriptionLifecycleNoticeCurrent(
              transaction,
              current.userId,
              current.scheduledFor,
              current.context,
              at,
            )
          : true;
        const requestedResponse =
          REQUESTED_DELIVERY_RULE_CODES.has(current.automationRule.code) &&
          current.context !== null &&
          typeof current.context === 'object' &&
          !Array.isArray(current.context) &&
          // B4: a reply to the customer's own message (command or a reply to a
          // proactive message) is requested, never a reminder.
          (current.context.source === 'WHATSAPP_COACH_COMMAND' ||
            current.context.source === 'COACH_PROACTIVE_RESPONSE_V1') &&
          typeof current.context.sourceMessageId === 'string' &&
          !!current.conversationId &&
          !!(await transaction.message.findFirst({
            where: {
              id: current.context.sourceMessageId,
              conversationId: current.conversationId,
              direction: 'INBOUND',
              type: 'TEXT',
              conversation: { userId: current.userId, status: 'ACTIVE' },
            },
            select: { id: true },
          }));

        const requestedAudioClarification =
          REQUESTED_DELIVERY_RULE_CODES.has(current.automationRule.code) &&
          current.context !== null &&
          typeof current.context === 'object' &&
          !Array.isArray(current.context) &&
          current.context.source === 'AUDIO_TRANSCRIPTION_CLARIFICATION' &&
          typeof current.context.audioSourceMessageId === 'string' &&
          typeof current.context.audioJobId === 'string' &&
          !!current.conversationId &&
          !!(await transaction.aIJob.findFirst({
            where: {
              id: current.context.audioJobId,
              userId: current.userId,
              conversationId: current.conversationId,
              messageId: current.context.audioSourceMessageId,
              type: 'AUDIO',
              status: 'FAILED',
              message: {
                direction: 'INBOUND',
                type: 'AUDIO',
                conversation: { userId: current.userId, status: 'ACTIVE' },
              },
            },
            select: { id: true },
          }));

        const requestedAudioUnavailableNotice =
          REQUESTED_DELIVERY_RULE_CODES.has(current.automationRule.code) &&
          current.context !== null &&
          typeof current.context === 'object' &&
          !Array.isArray(current.context) &&
          current.context.source === AUDIO_UNAVAILABLE_SOURCE &&
          typeof current.context.audioSourceMessageId === 'string' &&
          !!current.conversationId &&
          !!(await transaction.message.findFirst({
            where: {
              id: current.context.audioSourceMessageId,
              conversationId: current.conversationId,
              direction: 'INBOUND',
              type: 'AUDIO',
              conversation: { userId: current.userId, status: 'ACTIVE' },
            },
            select: { id: true },
          }));

        // B2 (22/10): system notices tied to a customer turn are requested
        // replies, not optional reminders; access is still checked below.
        const requestedTurnNotice =
          REQUESTED_DELIVERY_RULE_CODES.has(current.automationRule.code) &&
          current.context !== null &&
          typeof current.context === 'object' &&
          !Array.isArray(current.context) &&
          !!current.conversationId &&
          ((current.context.source === WORKOUT_GENERATION_ACK_SOURCE &&
            typeof current.context.acknowledgedMessageId === 'string' &&
            !!(await transaction.message.findFirst({
              where: {
                id: current.context.acknowledgedMessageId,
                conversationId: current.conversationId,
                direction: 'INBOUND',
                conversation: { userId: current.userId, status: 'ACTIVE' },
              },
              select: { id: true },
            }))) ||
            (current.context.source === ORDERED_TURN_TERMINATED_SOURCE &&
              typeof current.context.terminatedEventId === 'string' &&
              !!(await transaction.outboxEvent.findFirst({
                where: {
                  id: current.context.terminatedEventId,
                  status: 'DEAD_LETTER',
                },
                select: { id: true },
              }))));

        const requestedUnsupportedMessageNotice =
          REQUESTED_DELIVERY_RULE_CODES.has(current.automationRule.code) &&
          current.context !== null &&
          typeof current.context === 'object' &&
          !Array.isArray(current.context) &&
          current.context.source === UNSUPPORTED_MESSAGE_SOURCE &&
          typeof current.context.unsupportedInstanceName === 'string' &&
          typeof current.context.unsupportedExternalMessageId === 'string' &&
          !!current.conversationId &&
          !!(await transaction.conversation.findFirst({
            where: {
              id: current.conversationId,
              userId: current.userId,
              status: 'ACTIVE',
            },
            select: { id: true },
          })) &&
          !!(await transaction.evolutionInboundEvent.findUnique({
            where: {
              instanceName_externalMessageId: {
                instanceName: current.context.unsupportedInstanceName,
                externalMessageId: current.context.unsupportedExternalMessageId,
              },
            },
            select: { id: true },
          }));

        if (
          !current.user.isActive ||
          // B4: disabling the proactive DAILY_COACH rule never silences a
          // validated requested reply; REQUESTED_REPLY keeps its own switch.
          (!current.automationRule.enabled &&
            !(
              current.automationRule.code ===
                AUTOMATION_RULE_CODES.DAILY_COACH &&
              (requestedResponse ||
                requestedAudioClarification ||
                requestedAudioUnavailableNotice ||
                requestedUnsupportedMessageNotice ||
                requestedTurnNotice)
            )) ||
          !preferences ||
          !lifecycleNoticeIsCurrent ||
          (!subscriptionLifecycleNotice &&
            !requestedResponse &&
            !requestedAudioClarification &&
            !requestedAudioUnavailableNotice &&
            !requestedUnsupportedMessageNotice &&
            !requestedTurnNotice &&
            !this.isRuleEnabled(
              current.automationRule.code as AutomationRuleCode,
              preferences,
            ))
        ) {
          const canceled = await transaction.scheduledMessage.update({
            where: {
              id: current.id,
            },
            data: {
              status: ScheduledMessageStatus.CANCELED,
            },
            include: {
              automationRule: true,
            },
          });

          return {
            shouldSend: false as const,
            message: canceled,
          };
        }

        if (!subscriptionLifecycleNotice) {
          try {
            const dispatchAccess =
              await this.subscriptionAccessService.requireAccessInTransaction(
                transaction,
                current.userId,
                at,
              );
            if (
              current.context &&
              typeof current.context === 'object' &&
              !Array.isArray(current.context) &&
              typeof current.context.weeklyKey === 'string' &&
              current.context.weeklyKey.startsWith('coach-weekly-v1:') &&
              current.context.weeklyPlanType !== dispatchAccess.plan.type
            ) {
              const stored = await transaction.coachMessage.findFirst({
                where: {
                  id: current.coachMessageId ?? '',
                  userId: current.userId,
                },
                select: { context: true },
              });
              const context = stored?.context;
              if (
                !this.weeklySnapshots ||
                !context ||
                typeof context !== 'object' ||
                Array.isArray(context) ||
                !context.weeklySnapshot ||
                typeof context.weeklySnapshot !== 'object' ||
                Array.isArray(context.weeklySnapshot) ||
                context.weeklySnapshot.userId !== current.userId
              )
                throw new ForbiddenException('WEEKLY_SNAPSHOT_NOT_OWNED');
              current.content = this.weeklySnapshots.render(
                context.weeklySnapshot as unknown as import('./coach-weekly-snapshot.service').CoachWeeklySnapshot,
                dispatchAccess.plan.type,
              );
              await transaction.scheduledMessage.update({
                where: { id: current.id },
                data: {
                  content: current.content,
                  context: {
                    ...current.context,
                    weeklyPlanType: dispatchAccess.plan.type,
                  },
                },
              });
            }
          } catch (error: unknown) {
            if (!(error instanceof ForbiddenException)) {
              throw error;
            }

            const canceled = await transaction.scheduledMessage.update({
              where: {
                id: current.id,
              },
              data: {
                status: ScheduledMessageStatus.CANCELED,
                leaseExpiresAt: null,
              },
              include: {
                automationRule: true,
              },
            });

            return {
              shouldSend: false as const,
              message: canceled,
            };
          }
        }

        if (
          this.intakeLedger &&
          current.context &&
          typeof current.context === 'object' &&
          !Array.isArray(current.context) &&
          current.context.source === COACH_PROACTIVE_SOURCE
        ) {
          const intent = current.context.intent;
          const alreadyReported =
            intent === 'LUNCH_CHECK' || intent === 'DINNER_CHECK'
              ? await this.intakeLedger.hasMeal(
                  current.userId,
                  intent === 'LUNCH_CHECK' ? 'LUNCH' : 'DINNER',
                  at,
                  current.user.preferences?.timezone,
                )
              : intent === 'HYDRATION_CHECK' &&
                (await this.intakeLedger.hydrationGoalReached(
                  current.userId,
                  at,
                  current.user.preferences?.timezone,
                ));
          if (alreadyReported) {
            const canceled = await transaction.scheduledMessage.update({
              where: { id: current.id },
              data: { status: 'CANCELED', leaseExpiresAt: null },
              include: { automationRule: true },
            });
            return { shouldSend: false as const, message: canceled };
          }
        }
        if (this.isControlledOutreachContext(current.context)) {
          const activeAcquisition =
            await transaction.coachProfileAcquisitionCycle.findFirst({
              where: {
                userId: current.userId,
                active: true,
                askedAt: { not: null },
                expiresAt: { gt: at },
                status: {
                  in: [
                    CoachProfileAcquisitionCycleStatus.ASKED,
                    CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING,
                  ],
                },
              },
              select: { id: true },
              orderBy: [{ askedAt: 'desc' }, { id: 'desc' }],
            });
          if (activeAcquisition) {
            const canceled = await transaction.scheduledMessage.update({
              where: { id: current.id },
              data: {
                status: ScheduledMessageStatus.CANCELED,
                leaseExpiresAt: null,
              },
              include: { automationRule: true },
            });
            return {
              shouldSend: false as const,
              message: canceled,
            };
          }
        }

        if (
          !subscriptionLifecycleNotice &&
          this.isControlledOutreachContext(current.context)
        ) {
          await transaction.$queryRaw`
            WITH advisory_lock AS (
              SELECT pg_advisory_xact_lock(hashtext(${`controlled-outreach-user:${current.userId}`}))
            )
            SELECT true AS "locked"
            FROM advisory_lock
          `;
          const userPreferences: CoachProactivePreferences =
            current.user.preferences ?? {};
          const allowedAt = this.proactiveSchedule.nextAllowedSendAt(
            at,
            userPreferences,
          );
          const range = this.proactiveSchedule.localDayRange(
            at,
            userPreferences.timezone,
          );
          const [sentToday, recent, inFlight] = await Promise.all([
            transaction.scheduledMessage.findMany({
              where: {
                userId: current.userId,
                id: { not: current.id },
                AND: [
                  {
                    OR: CONTROLLED_OUTREACH_SOURCES.map((source) => ({
                      context: { path: ['source'], equals: source },
                    })),
                  },
                  {
                    OR: [
                      {
                        status: ScheduledMessageStatus.SENT,
                        sentAt: { gte: range.start, lt: range.end },
                      },
                      {
                        status: ScheduledMessageStatus.SENDING,
                        scheduledFor: { gte: range.start, lt: range.end },
                        leaseExpiresAt: { gt: at },
                      },
                    ],
                  },
                ],
              },
              select: { sentAt: true },
              take: COACH_PROACTIVE_DAILY_CAP,
            }),
            transaction.scheduledMessage.findFirst({
              where: {
                userId: current.userId,
                id: { not: current.id },
                status: ScheduledMessageStatus.SENT,
                sentAt: {
                  gt: new Date(
                    at.getTime() - COACH_PROACTIVE_MIN_GAP_MINUTES * 60_000,
                  ),
                  lt: at,
                },
                OR: CONTROLLED_OUTREACH_SOURCES.map((source) => ({
                  context: { path: ['source'], equals: source },
                })),
              },
              select: { sentAt: true },
              orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
            }),
            transaction.scheduledMessage.findFirst({
              where: {
                userId: current.userId,
                id: { not: current.id },
                status: ScheduledMessageStatus.SENDING,
                leaseExpiresAt: { gt: at },
                OR: CONTROLLED_OUTREACH_SOURCES.map((source) => ({
                  context: { path: ['source'], equals: source },
                })),
              },
              select: { id: true },
              orderBy: [{ leaseExpiresAt: 'desc' }, { id: 'desc' }],
            }),
          ]);
          const cooldownAt = inFlight
            ? new Date(at.getTime() + COACH_PROACTIVE_MIN_GAP_MINUTES * 60_000)
            : recent?.sentAt
              ? new Date(
                  recent.sentAt.getTime() +
                    COACH_PROACTIVE_MIN_GAP_MINUTES * 60_000,
                )
              : at;
          const capAt =
            sentToday.length >= COACH_PROACTIVE_DAILY_CAP
              ? this.proactiveSchedule.nextAllowedSendAt(
                  range.end,
                  userPreferences,
                )
              : at;
          const deferredUntil = this.proactiveSchedule.nextAllowedSendAt(
            new Date(
              Math.max(
                allowedAt.getTime(),
                cooldownAt.getTime(),
                capAt.getTime(),
              ),
            ),
            userPreferences,
          );
          if (deferredUntil > at) {
            // B2 (22/10): the trigger fires again at deferredUntil; an outreach
            // that could only go out after its relevance window is canceled,
            // never delivered late (no bulk of stale reminders).
            const stale =
              current.createdAt instanceof Date &&
              deferredUntil.getTime() - current.createdAt.getTime() >
                CONTROLLED_OUTREACH_MAX_DEFERRAL_MS;
            const deferred = await transaction.scheduledMessage.update({
              where: { id: current.id },
              data: stale
                ? {
                    status: ScheduledMessageStatus.CANCELED,
                    leaseExpiresAt: null,
                  }
                : {
                    status: ScheduledMessageStatus.PENDING,
                    scheduledFor: deferredUntil,
                    leaseExpiresAt: null,
                  },
              include: { automationRule: true },
            });
            return { shouldSend: false as const, message: deferred };
          }
        }

        const deliveryReference = protectWorkout ? randomUUID() : undefined;
        const message = await transaction.scheduledMessage.update({
          where: {
            id: current.id,
          },
          data: {
            status: ScheduledMessageStatus.SENDING,
            attempts: {
              increment: 1,
            },
            // A lost HTTP response cannot distinguish delivery from a lost request.
            // Persist the fence before POST so even a worker crash cannot replay it.
            ...(deliveryReference &&
            typeof current.context === 'object' &&
            current.context !== null &&
            !Array.isArray(current.context)
              ? {
                  context: {
                    ...current.context,
                    deliveryReference,
                    deliveryStartedAt: at.toISOString(),
                  } as Prisma.InputJsonObject,
                }
              : {}),
            leaseExpiresAt: new Date(at.getTime() + 60_000),
          },
          include: {
            automationRule: true,
            user: {
              select: {
                isActive: true,
                phone: true,
                phoneE164: true,
                preferences: true,
              },
            },
          },
        });

        return {
          shouldSend: true as const,
          deliveryReference,
          message,
        };
      },
      {
        maxWait: 5_000,
        timeout: 10_000,
      },
    );

    if (!claimed.shouldSend) {
      if (claimed.lookupReference) {
        const externalId = await this.evolutionGateway
          .findAcceptedWorkout(
            claimed.message.user.phoneE164 ?? claimed.message.user.phone,
            this.workoutWireText(
              claimed.message.content,
              claimed.lookupReference,
            ),
          )
          .catch(() => null);
        if (externalId) {
          await this.persistSuccessfulSend(
            claimed.message.id,
            externalId,
            new Date(),
            false,
            claimed.lookupReference,
          );
          return this.prisma.scheduledMessage.findUniqueOrThrow({
            where: { id: claimed.message.id },
            include: { automationRule: true },
          });
        }
        const context = claimed.message.context as Prisma.JsonObject;
        const started =
          typeof context.deliveryStartedAt === 'string'
            ? Date.parse(context.deliveryStartedAt)
            : claimed.message.createdAt.getTime();
        if (
          at.getTime() - started >= 600_000 &&
          context.deliveryAlert !== true
        ) {
          const alert = await this.prisma.scheduledMessage.updateMany({
            where: {
              id: claimed.message.id,
              status: ScheduledMessageStatus.SENDING,
              context: { equals: context as Prisma.InputJsonObject },
            },
            data: {
              context: {
                ...context,
                deliveryAlert: true,
                deliveryAlertAt: at.toISOString(),
              } as Prisma.InputJsonObject,
            },
          });
          if (alert.count)
            this.logger.warn({
              event: 'WORKOUT_DELIVERY_PENDING',
              scheduledMessageId: claimed.message.id,
            });
        }
      }
      return claimed.message;
    }

    let sent: Awaited<ReturnType<EvolutionGateway['sendText']>>;
    try {
      sent = await this.evolutionGateway.sendText({
        number: claimed.message.user.phoneE164 ?? claimed.message.user.phone,
        text: this.workoutWireText(
          claimed.message.content,
          claimed.deliveryReference,
        ),
      });
    } catch (error: unknown) {
      const rejectedBeforeAcceptance =
        error instanceof EvolutionSendError &&
        [400, 401, 403, 404, 422, 429].includes(error.providerStatus ?? 0);
      if (
        this.isRequestedWorkout(claimed.message.context) &&
        !rejectedBeforeAcceptance
      ) {
        throw error;
      }
      await this.prisma.scheduledMessage.updateMany({
        where: {
          id: claimed.message.id,
          status: ScheduledMessageStatus.SENDING,
        },
        data: {
          status: ScheduledMessageStatus.FAILED,
          leaseExpiresAt: null,
        },
      });

      if (error instanceof Error) {
        throw error;
      }

      throw new BadGatewayException(
        'Falha não identificada no envio da automação',
      );
    }

    await this.persistSuccessfulSend(
      claimed.message.id,
      sent.externalMessageId,
      new Date(),
      this.isCoachProactiveContext(claimed.message.context),
      claimed.deliveryReference,
    );

    return this.prisma.scheduledMessage.findUniqueOrThrow({
      where: {
        id: claimed.message.id,
      },
      include: {
        automationRule: true,
      },
    });
  }

  async listWorkoutDeliveryAlerts() {
    const rows = await this.prisma.scheduledMessage.findMany({
      where: {
        status: ScheduledMessageStatus.SENDING,
        context: { path: ['deliveryAlert'], equals: true },
      },
      orderBy: { scheduledFor: 'asc' },
      select: {
        id: true,
        userId: true,
        scheduledFor: true,
        context: true,
        content: true,
        user: { select: { name: true, phone: true, phoneE164: true } },
      },
    });
    return rows.map(({ context, ...row }) => {
      const fields = context as Prisma.JsonObject;
      return {
        ...row,
        reference: fields.deliveryReference,
        partIndex: fields.partIndex,
        partCount: fields.partCount,
        alertedAt: fields.deliveryAlertAt,
      };
    });
  }

  async requeueMissingWorkout(id: string, reference: unknown, adminId: string) {
    const row = await this.prisma.scheduledMessage.findUnique({
      where: { id },
      include: { user: { select: { phone: true, phoneE164: true } } },
    });
    if (!row) throw new NotFoundException('Entrega n�o encontrada');
    const context = row.context as Prisma.JsonObject;
    if (
      !this.isRequestedWorkout(row.context) ||
      typeof reference !== 'string' ||
      context.deliveryReference !== reference ||
      context.deliveryAlert !== true ||
      row.status !== ScheduledMessageStatus.SENDING
    )
      throw new BadRequestException('O alerta mudou. Atualize o painel.');
    const externalId = await this.evolutionGateway.findAcceptedWorkout(
      row.user.phoneE164 ?? row.user.phone,
      this.workoutWireText(row.content, reference),
    );
    if (externalId) {
      await this.persistSuccessfulSend(
        id,
        externalId,
        new Date(),
        false,
        reference,
      );
      return { alreadyAccepted: true };
    }
    const updated = await this.prisma.scheduledMessage.updateMany({
      where: {
        id,
        status: ScheduledMessageStatus.SENDING,
        context: { equals: context as Prisma.InputJsonObject },
      },
      data: {
        status: ScheduledMessageStatus.PENDING,
        leaseExpiresAt: null,
        context: {
          ...context,
          deliveryAlert: false,
          deliveryReference: null,
          previousDeliveryReference: reference,
          resendRequestedBy: adminId,
          resendRequestedAt: new Date().toISOString(),
        } as Prisma.InputJsonObject,
      },
    });
    if (!updated.count)
      throw new BadRequestException('O alerta mudou. Atualize o painel.');
    return { alreadyAccepted: false };
  }

  async confirmObservedWorkout(
    id: string,
    reference: unknown,
    adminId: string,
  ) {
    if (typeof reference !== 'string' || !reference.trim())
      throw new BadRequestException('Informe a refer�ncia vis�vel no WhatsApp');
    const row = await this.prisma.scheduledMessage.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Entrega n�o encontrada');
    const context = row.context as Prisma.JsonObject;
    if (
      !this.isRequestedWorkout(row.context) ||
      context.deliveryReference !== reference.trim() ||
      context.deliveryAlert !== true
    )
      throw new BadRequestException('Refer�ncia ou alerta incompat�vel');
    if (row.status === ScheduledMessageStatus.SENT)
      return { status: row.status };
    const result = await this.prisma.scheduledMessage.updateMany({
      where: {
        id,
        status: ScheduledMessageStatus.SENDING,
        context: { equals: context as Prisma.InputJsonObject },
      },
      data: {
        status: ScheduledMessageStatus.SENT,
        sentAt: new Date(),
        leaseExpiresAt: null,
        context: {
          ...context,
          deliveryConfirmedByAdmin: adminId,
        } as Prisma.InputJsonObject,
      },
    });
    if (!result.count) {
      const current = await this.prisma.scheduledMessage.findUnique({
        where: { id },
      });
      if (current?.status !== ScheduledMessageStatus.SENT)
        throw new BadRequestException('Estado da entrega mudou');
    }
    return { status: ScheduledMessageStatus.SENT };
  }

  private workoutWireText(content: string, reference?: string): string {
    return reference ? content.trim() + '\n\nRef. ' + reference : content;
  }

  private isRequestedWorkout(context: Prisma.JsonValue): boolean {
    return (
      typeof context === 'object' &&
      context !== null &&
      !Array.isArray(context) &&
      context.source === 'WHATSAPP_COACH_COMMAND' &&
      (context.intent === 'WORKOUT' || context.intent === 'BOTH')
    );
  }

  private async persistSuccessfulSend(
    scheduledMessageId: string,
    externalMessageId: string,
    sentAt: Date,
    proactive = false,
    reference?: string,
  ): Promise<void> {
    let persistenceError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const persisted = await this.prisma.scheduledMessage.updateMany({
          where: {
            id: scheduledMessageId,
            status: ScheduledMessageStatus.SENDING,
            ...(reference
              ? { context: { path: ['deliveryReference'], equals: reference } }
              : {}),
          },
          data: {
            status: ScheduledMessageStatus.SENT,
            externalMessageId,
            sentAt,
            ...(proactive
              ? {
                  responseExpiresAt: new Date(
                    sentAt.getTime() +
                      COACH_PROACTIVE_RESPONSE_WINDOW_HOURS * 3_600_000,
                  ),
                }
              : {}),
            leaseExpiresAt: null,
          },
        });
        if (persisted.count > 0) return;
        const current = await this.prisma.scheduledMessage.findUnique({
          where: { id: scheduledMessageId },
          select: { status: true, externalMessageId: true },
        });
        if (
          current?.status === ScheduledMessageStatus.SENT &&
          current.externalMessageId === externalMessageId
        ) {
          return;
        }
        throw new Error('Estado do envio mudou antes da confirmação local');
      } catch (error: unknown) {
        persistenceError = error;
      }
    }
    if (persistenceError instanceof Error) throw persistenceError;
    throw new BadGatewayException(
      'Envio aceito pelo provider sem confirmação local persistida',
    );
  }

  private getOrCreatePreferences(userId: string) {
    return this.prisma.userAutomationPreference.upsert({
      where: {
        userId,
      },
      update: {},
      create: {
        userId,
      },
    });
  }

  private async materializeProactiveSlot(
    userId: string,
    slot: CoachProactiveSlot,
  ): Promise<boolean> {
    const rule = await this.prisma.automationRule.findUnique({
      where: { code: slot.ruleCode },
    });
    if (!rule?.enabled) return false;
    const existing = await this.prisma.scheduledMessage.findUnique({
      where: {
        userId_automationRuleId_scheduledFor: {
          userId,
          automationRuleId: rule.id,
          scheduledFor: slot.scheduledFor,
        },
      },
      select: { id: true },
    });
    if (existing) return false;

    const realized = await this.coachService.generateProactiveContent(
      userId,
      slot,
    );
    if (!realized) return false;
    try {
      await this.prisma.$transaction(async (transaction) => {
        const conversation = await transaction.conversation.findFirst({
          where: { userId, status: 'ACTIVE' },
          orderBy: [{ lastMessageAt: 'desc' }, { startedAt: 'desc' }],
          select: { id: true },
        });
        const coachMessage = await transaction.coachMessage.upsert({
          where: { idempotencyKey: realized.operationKey },
          update: {},
          create: {
            userId,
            type: 'FOLLOW_UP',
            idempotencyKey: realized.operationKey,
            content: realized.content,
            context: {
              source: COACH_PROACTIVE_SOURCE,
              intent: slot.intent,
              slotKey: slot.slotKey,
              ruleCode: slot.ruleCode,
              ...realized.context,
            },
            scheduledFor: slot.scheduledFor,
          },
        });
        const scheduledMessage = await transaction.scheduledMessage.create({
          data: {
            userId,
            automationRuleId: rule.id,
            scheduledFor: slot.scheduledFor,
            content: coachMessage.content,
            conversationId: conversation?.id,
            coachMessageId: coachMessage.id,
            responseExpiresAt: new Date(
              slot.scheduledFor.getTime() +
                COACH_PROACTIVE_RESPONSE_WINDOW_HOURS * 3_600_000,
            ),
            context: {
              source: COACH_PROACTIVE_SOURCE,
              intent: slot.intent,
              slotKey: slot.slotKey,
              ruleCode: slot.ruleCode,
              ...realized.context,
            },
          },
          include: { automationRule: true },
        });
        await this.eventBus.publish(
          {
            eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
            aggregateType: 'SCHEDULED_MESSAGE',
            aggregateId: scheduledMessage.id,
            payload: {
              scheduledMessageId: scheduledMessage.id,
              userId,
              automationRuleId: rule.id,
              ruleCode: slot.ruleCode,
              source: COACH_PROACTIVE_SOURCE,
              intent: slot.intent,
              slotKey: slot.slotKey,
            },
            availableAt: slot.scheduledFor,
          },
          transaction,
        );
      });
      return true;
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return false;
      }
      throw error;
    }
  }

  private async proactiveCountInPeriod(
    userId: string,
    start: Date,
    end: Date,
  ): Promise<number> {
    const messages = await this.prisma.coachMessage.findMany({
      where: {
        userId,
        scheduledFor: { gte: start, lt: end },
        context: { path: ['source'], equals: COACH_PROACTIVE_SOURCE },
      },
      select: { context: true },
      take: COACH_PROACTIVE_DAILY_CAP,
    });
    return messages.filter((message) =>
      this.isCoachProactiveContext(message.context),
    ).length;
  }

  private async hasProactiveCooldownConflict(
    userId: string,
    slot: CoachProactiveSlot,
  ): Promise<boolean> {
    const minimumGapMs = COACH_PROACTIVE_MIN_GAP_MINUTES * 60_000;
    const messages = await this.prisma.coachMessage.findMany({
      where: {
        userId,
        scheduledFor: {
          gt: new Date(slot.scheduledFor.getTime() - minimumGapMs),
          lt: slot.scheduledFor,
        },
        context: { path: ['source'], equals: COACH_PROACTIVE_SOURCE },
      },
      select: { context: true, scheduledFor: true },
      orderBy: [{ scheduledFor: 'desc' }, { id: 'desc' }],
      take: 10,
    });
    return messages.some((message) => {
      if (
        !message.scheduledFor ||
        !this.isCoachProactiveContext(message.context)
      ) {
        return false;
      }
      const elapsedMs =
        slot.scheduledFor.getTime() - message.scheduledFor.getTime();
      return elapsedMs > 0 && elapsedMs < minimumGapMs;
    });
  }

  private isCoachProactiveContext(value: Prisma.JsonValue): boolean {
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      Reflect.get(value, 'source') === COACH_PROACTIVE_SOURCE
    );
  }

  private isControlledOutreachContext(value: Prisma.JsonValue): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const source = Reflect.get(value, 'source');
    return (
      typeof source === 'string' &&
      CONTROLLED_OUTREACH_SOURCES.some((candidate) => candidate === source)
    );
  }

  private async isSubscriptionLifecycleNoticeCurrent(
    transaction: Prisma.TransactionClient,
    userId: string,
    scheduledFor: Date,
    context: Prisma.JsonValue,
    at: Date,
  ): Promise<boolean> {
    const rawNoticeKey =
      typeof context === 'object' && context !== null && !Array.isArray(context)
        ? Reflect.get(context, 'noticeKey')
        : null;
    const noticeKey = typeof rawNoticeKey === 'string' ? rawNoticeKey : null;

    if (noticeKey?.startsWith('activated:')) {
      const rawCycle =
        typeof context === 'object' &&
        context !== null &&
        !Array.isArray(context)
          ? context.activationCycle
          : undefined;
      const cycle = activationCycleReference(rawCycle);
      return (
        cycle !== null &&
        (await fundedActivationCycle(transaction, userId, cycle, at)) !== null
      );
    }

    const subscription = await transaction.subscription.findFirst({
      where: {
        userId,
        status: {
          in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE],
        },
      },
      select: {
        id: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (
      !subscription?.currentPeriodEnd ||
      subscription.cancelAtPeriodEnd ||
      at.getTime() >= scheduledFor.getTime() + 86_400_000
    ) {
      return false;
    }

    const allowedTimes = [3, 2, 1, 0].map(
      (days) => subscription.currentPeriodEnd!.getTime() - days * 86_400_000,
    );
    if (!allowedTimes.includes(scheduledFor.getTime())) {
      return false;
    }

    if (!noticeKey) {
      return true;
    }

    const expectedPrefix = `${subscription.id}:${subscription.currentPeriodEnd.toISOString()}:`;
    return noticeKey.startsWith(expectedPrefix);
  }

  private isRuleEnabled(
    ruleCode: AutomationRuleCode,
    preferences: {
      remindersEnabled: boolean;
      workoutReminderEnabled: boolean;
      mealReminderEnabled: boolean;
      hydrationReminderEnabled: boolean;
      progressReminderEnabled: boolean;
    },
  ): boolean {
    // B4: REQUESTED_REPLY is not a reminder; only a validated requesting
    // source may send through it (see the dispatcher), never a preference.
    if (ruleCode === AUTOMATION_RULE_CODES.REQUESTED_REPLY) return false;
    if (!preferences.remindersEnabled) {
      return false;
    }

    switch (ruleCode) {
      case AUTOMATION_RULE_CODES.DAILY_WORKOUT:
        return preferences.workoutReminderEnabled;
      case AUTOMATION_RULE_CODES.MEAL_REMINDER:
        return preferences.mealReminderEnabled;
      case AUTOMATION_RULE_CODES.HYDRATION_REMINDER:
        return preferences.hydrationReminderEnabled;
      case AUTOMATION_RULE_CODES.DAILY_CHECK_IN:
      case AUTOMATION_RULE_CODES.WEEKLY_SUMMARY:
      case AUTOMATION_RULE_CODES.DAILY_COACH:
      case AUTOMATION_RULE_CODES.WEEKLY_REVIEW:
      case AUTOMATION_RULE_CODES.MONTHLY_REVIEW:
      case AUTOMATION_RULE_CODES.REENGAGEMENT:
      case AUTOMATION_RULE_CODES.SUBSCRIPTION_LIFECYCLE:
        return preferences.progressReminderEnabled;
      case AUTOMATION_RULE_CODES.GOOD_MORNING:
        return true;
    }
  }

  private disabledCodes(preferences: {
    workoutReminderEnabled: boolean;
    mealReminderEnabled: boolean;
    hydrationReminderEnabled: boolean;
    progressReminderEnabled: boolean;
  }): AutomationRuleCode[] {
    const codes: AutomationRuleCode[] = [];

    if (!preferences.workoutReminderEnabled) {
      codes.push(AUTOMATION_RULE_CODES.DAILY_WORKOUT);
    }

    if (!preferences.mealReminderEnabled) {
      codes.push(AUTOMATION_RULE_CODES.MEAL_REMINDER);
    }

    if (!preferences.hydrationReminderEnabled) {
      codes.push(AUTOMATION_RULE_CODES.HYDRATION_REMINDER);
    }

    if (!preferences.progressReminderEnabled) {
      codes.push(
        AUTOMATION_RULE_CODES.DAILY_CHECK_IN,
        AUTOMATION_RULE_CODES.WEEKLY_SUMMARY,
        AUTOMATION_RULE_CODES.DAILY_COACH,
        AUTOMATION_RULE_CODES.WEEKLY_REVIEW,
        AUTOMATION_RULE_CODES.MONTHLY_REVIEW,
        AUTOMATION_RULE_CODES.REENGAGEMENT,
      );
    }

    return codes;
  }

  private async materializeRetentionMessages(at: Date): Promise<void> {
    const batchSize = 100;
    let cursor: string | undefined;

    while (true) {
      const users = await this.prisma.user.findMany({
        where: {
          isActive: true,
          automationPreference: {
            is: {
              remindersEnabled: true,
              progressReminderEnabled: true,
            },
          },
        },
        select: {
          id: true,
        },
        orderBy: {
          id: 'asc',
        },
        take: batchSize,
        ...(cursor
          ? {
              cursor: {
                id: cursor,
              },
              skip: 1,
            }
          : {}),
      });

      if (users.length === 0) {
        return;
      }

      const snapshotDate = this.utcDay(at);

      for (const user of users) {
        try {
          // When installed, the factual engine owns weekly scheduling even while OFF.
          // Do not fall back to legacy weekly generation and abort other retention rules.
          const factualWeekly = !!this.weeklySnapshots;
          try {
            const access = await this.subscriptionAccessService.requireAccess(
              user.id,
              at,
            );
            if (
              this.weeklySnapshots &&
              this.weeklyEnabled(user.id) &&
              ['BASIC', 'PREMIUM'].includes(access.plan.type)
            ) {
              await this.materializeWeeklySummary(user.id, at);
            }
          } catch (error: unknown) {
            if (error instanceof ForbiddenException) {
              continue;
            }
            throw error;
          }

          const existingHabit = await this.prisma.habitSnapshot.findUnique({
            where: {
              userId_snapshotDate: {
                userId: user.id,
                snapshotDate,
              },
            },
          });

          if (!existingHabit) {
            await this.coachIntelligence.recalculateUser(user.id, at);
          }

          const risk = await this.prisma.churnRiskAssessment.findUnique({
            where: {
              userId_snapshotDate: {
                userId: user.id,
                snapshotDate,
              },
            },
          });
          const experience = await this.coachIntelligence.getExperienceSignals(
            user.id,
            at,
          );
          const preferredHour =
            experience.whatsapp.preferredHourUtc ??
            (await this.behavioralIntelligence.preferredScheduleHour(
              user.id,
              at,
            ));
          const schedules: Array<{
            code: AutomationRuleCode;
            scheduledFor: Date;
          }> = [
            ...(experience.canSendCoachMessage
              ? [
                  {
                    code: AUTOMATION_RULE_CODES.DAILY_COACH,
                    scheduledFor: this.atUtcHour(snapshotDate, preferredHour),
                  },
                ]
              : []),
            ...(!factualWeekly
              ? [
                  {
                    code: AUTOMATION_RULE_CODES.WEEKLY_REVIEW,
                    scheduledFor: this.atUtcHour(
                      this.weekStart(snapshotDate),
                      preferredHour,
                    ),
                  },
                ]
              : []),
            {
              code: AUTOMATION_RULE_CODES.MONTHLY_REVIEW,
              scheduledFor: this.atUtcHour(
                new Date(
                  Date.UTC(
                    snapshotDate.getUTCFullYear(),
                    snapshotDate.getUTCMonth(),
                    1,
                  ),
                ),
                preferredHour,
              ),
            },
          ];

          if (
            risk &&
            risk.daysInactive >= 3 &&
            risk.level !== ChurnRiskLevel.LOW &&
            experience.canSendCoachMessage
          ) {
            schedules.push({
              code: AUTOMATION_RULE_CODES.REENGAGEMENT,
              scheduledFor: this.atUtcHour(snapshotDate, preferredHour),
            });
          }

          for (const schedule of schedules) {
            if (
              await this.hasScheduledInPeriod(
                user.id,
                schedule.code,
                schedule.scheduledFor,
              )
            ) {
              continue;
            }

            await this.scheduleMessage(
              user.id,
              schedule.code,
              schedule.scheduledFor,
            );
          }
        } catch {
          // Usuários sem contexto ou acesso válido são ignorados neste ciclo.
        }
      }

      if (users.length < batchSize) {
        return;
      }

      cursor = users.at(-1)?.id;
    }
  }

  private weeklyEnabled(userId: string): boolean {
    return weeklyReportEnabled(
      userId,
      this.config?.get<unknown>('COACH_WEEKLY_REPORT_MODE') ?? 'OFF',
      this.config?.get<unknown>('COACH_WEEKLY_REPORT_CANARY_USER_IDS') ?? '',
      this.config?.get<unknown>('COACH_WEEKLY_REPORT_GLOBAL_AUTHORIZED') ??
        'false',
    );
  }

  private async materializeWeeklySummary(userId: string, at: Date) {
    const snapshots = this.weeklySnapshots;
    if (!snapshots || !this.weeklyEnabled(userId)) return null;
    const access = await this.subscriptionAccessService.requireAccess(
      userId,
      at,
    );
    if (!['BASIC', 'PREMIUM'].includes(access.plan.type)) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, preferences: true, automationPreference: true },
    });
    if (
      !user?.isActive ||
      !user.automationPreference?.remindersEnabled ||
      !user.automationPreference.progressReminderEnabled
    )
      return null;
    const slot = this.proactiveSchedule.weeklySummarySlot(
      at,
      user.preferences ?? {},
      this.config?.get<string>('COACH_WEEKLY_SUMMARY_LOCAL_TIME') ?? '20:00',
    );
    if (!slot) return null;
    const rule = await this.prisma.automationRule.findUnique({
      where: { code: AUTOMATION_RULE_CODES.WEEKLY_SUMMARY },
    });
    if (!rule?.enabled) return null;
    const key = `coach-weekly-v1:${userId}:${slot.range.start.toISOString()}`;
    return this.prisma.$transaction(
      async (transaction) => {
        await transaction.$queryRaw`WITH acquired AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtext(${key}))) SELECT 1::int AS acquired FROM acquired`;
        const prior = await transaction.coachMessage.findUnique({
          where: { idempotencyKey: key },
          select: { id: true },
        });
        if (prior)
          return transaction.scheduledMessage.findUnique({
            where: { coachMessageId: prior.id },
            include: { automationRule: true },
          });
        const weeklyRules = [
          AUTOMATION_RULE_CODES.WEEKLY_SUMMARY,
          AUTOMATION_RULE_CODES.WEEKLY_REVIEW,
        ];
        const delivered = await transaction.scheduledMessage.findFirst({
          where: {
            userId,
            automationRule: { code: { in: weeklyRules } },
            scheduledFor: { gte: slot.range.start, lt: slot.range.end },
            status: { in: ['SENT', 'SENDING'] },
          },
          include: { automationRule: true },
        });
        if (delivered) return delivered;
        const day = this.proactiveSchedule.localDayRange(at, slot.timezone);
        const count = await transaction.scheduledMessage.count({
          where: {
            userId,
            scheduledFor: { gte: day.start, lt: day.end },
            status: { not: 'CANCELED' },
            OR: CONTROLLED_OUTREACH_SOURCES.map((source) => ({
              context: { path: ['source'], equals: source },
            })),
          },
        });
        if (count >= COACH_PROACTIVE_DAILY_CAP) return null;
        const recent = await transaction.scheduledMessage.findFirst({
          where: {
            userId,
            status: 'SENT',
            sentAt: {
              gt: new Date(
                at.getTime() - COACH_PROACTIVE_MIN_GAP_MINUTES * 60000,
              ),
            },
            OR: CONTROLLED_OUTREACH_SOURCES.map((source) => ({
              context: { path: ['source'], equals: source },
            })),
          },
          orderBy: { sentAt: 'desc' },
          select: { sentAt: true },
        });
        const scheduledFor = this.proactiveSchedule.nextAllowedSendAt(
          new Date(
            Math.max(
              slot.scheduledFor.getTime(),
              recent?.sentAt
                ? recent.sentAt.getTime() +
                    COACH_PROACTIVE_MIN_GAP_MINUTES * 60000
                : 0,
            ),
          ),
          user.preferences ?? {},
        );
        const snapshot = await snapshots.build(userId, slot.cutoff);
        const content = snapshots.render(snapshot, access.plan.type);
        const coach = await transaction.coachMessage.create({
          data: {
            userId,
            type: 'FOLLOW_UP',
            idempotencyKey: key,
            content,
            scheduledFor,
            context: {
              source: COACH_RETENTION_SOURCE,
              weeklySnapshot: snapshot as unknown as Prisma.InputJsonObject,
            },
          },
        });
        // Retire only pending duplicates from the same authorized weekly window.
        await transaction.scheduledMessage.updateMany({
          where: {
            userId,
            automationRule: { code: { in: weeklyRules } },
            scheduledFor: { gte: slot.range.start, lt: slot.range.end },
            status: 'PENDING',
          },
          data: { status: 'CANCELED' },
        });
        const conversation = await transaction.conversation.findFirst({
          where: { userId, status: 'ACTIVE' },
          orderBy: { lastMessageAt: 'desc' },
          select: { id: true },
        });
        const scheduled = await transaction.scheduledMessage.create({
          data: {
            userId,
            automationRuleId: rule.id,
            coachMessageId: coach.id,
            conversationId: conversation?.id,
            content,
            scheduledFor,
            context: {
              source: COACH_RETENTION_SOURCE,
              weeklyKey: key,
              weeklyPlanType: access.plan.type,
              cutoff: slot.cutoff.toISOString(),
            },
          },
          include: { automationRule: true },
        });
        await this.eventBus.publish(
          {
            eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
            aggregateType: 'SCHEDULED_MESSAGE',
            aggregateId: scheduled.id,
            payload: {
              scheduledMessageId: scheduled.id,
              userId,
              automationRuleId: rule.id,
              ruleCode: rule.code,
            },
            availableAt: scheduledFor,
          },
          transaction,
        );
        return scheduled;
      },
      { timeout: 30000 },
    );
  }

  private async hasScheduledInPeriod(
    userId: string,
    code: AutomationRuleCode,
    scheduledFor: Date,
  ): Promise<boolean> {
    const range = this.schedulePeriod(code, scheduledFor);
    const existing = await this.prisma.scheduledMessage.findFirst({
      where: {
        userId,
        status: {
          not: ScheduledMessageStatus.CANCELED,
        },
        automationRule: {
          code,
        },
        scheduledFor: {
          gte: range.start,
          lt: range.end,
        },
      },
      select: {
        id: true,
      },
    });

    return existing !== null;
  }

  private schedulePeriod(code: AutomationRuleCode, value: Date) {
    if (code === AUTOMATION_RULE_CODES.WEEKLY_REVIEW) {
      const start = this.weekStart(this.utcDay(value));
      return {
        start,
        end: new Date(start.getTime() + 7 * 86_400_000),
      };
    }

    if (code === AUTOMATION_RULE_CODES.MONTHLY_REVIEW) {
      const start = new Date(
        Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), 1),
      );
      return {
        start,
        end: new Date(
          Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 1),
        ),
      };
    }

    const start = this.utcDay(value);
    return {
      start,
      end: new Date(start.getTime() + 86_400_000),
    };
  }

  private utcDay(value: Date): Date {
    return new Date(
      Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
    );
  }

  private weekStart(value: Date): Date {
    const day = value.getUTCDay() || 7;
    return new Date(value.getTime() - (day - 1) * 86_400_000);
  }

  private atUtcHour(value: Date, hour: number): Date {
    return new Date(
      Date.UTC(
        value.getUTCFullYear(),
        value.getUTCMonth(),
        value.getUTCDate(),
        hour,
      ),
    );
  }
}
