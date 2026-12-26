import { createHash } from 'crypto';
import { productiveWorkoutProfileFacts } from './productive-profile-facts';
import { CoachProfileAcquisitionField } from '@prisma/client';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ProfileAcquisitionAuthorizationService } from './profile-acquisition-authorization.service';
import {
  CoachProfileAcquisitionCycle,
  CoachProfileAcquisitionCycleStatus,
  CoachProfileValueSource,
  MessageDirection,
  MessageType,
  OutboundMessageStatus,
  ResponseType,
  ScheduledMessageStatus,
} from '@prisma/client';
import { EventBusService } from '../../event-bus/event-bus.service';
import { INTERNAL_EVENT } from '../../event-bus/event-bus.constants';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PROFILE_ACQUISITION_INTENT,
  type ProfileAcquisitionField,
  type ProfileAcquisitionConversationContext,
  type ProfileAcquisitionIntent,
} from '../coach-adaptive-profile-collector.contract';
import {
  CoachProfileMutationCommandFactoryService,
  CoachProfileMutationService,
} from './coach-profile-mutation.service';
import { ProfileAcquisitionCycleService } from './profile-acquisition-cycle.service';
import type {
  ProfileAcquisitionCaptureResult,
  ProfileAcquisitionRolloutReason,
  ProfileAcquisitionRolloutResult,
} from './profile-acquisition-internal-rollout.contract';
import { ProfileAcquisitionInternalEligibilityService } from './profile-acquisition-internal-eligibility.service';
import { ProfileAcquisitionOperationalConfigService } from './profile-acquisition-operational-config.service';
import { ProfileAcquisitionRuntimeService } from './profile-acquisition-runtime.service';
import {
  PROFILE_ACQUISITION_MODE,
  isWritingAcquisitionMode,
  modalityPromptKind,
  type ProfileAcquisitionMode,
  type ProfileQuestionSpecification,
  type RecognizedProfileAnswer,
} from './profile-acquisition.contract';
import { ProfileAnswerRecognizerService } from './profile-answer-recognizer.service';
import {
  ProfileQuestionRealizerService,
  ProfileQuestionSpecificationService,
} from './profile-question.service';
import { COACH_PROACTIVE_SOURCE } from '../../automation/coach-proactive.contract';
import { workoutDurableContinuation } from '../../workout/v2/execution/workout-durable-continuation.contract';

const ROLLOUT_ORIGIN = 'INTERNAL_PROFILE_ACQUISITION_ROLLOUT';
const WORKOUT_V2_ORIGIN = 'WORKOUT_V2_PRODUCTIVE_GENERATION';
const NUTRITION_V2_ORIGIN = 'NUTRITION_V2_PRODUCTIVE_GENERATION';
const COMBINED_V2_ORIGIN = 'COMBINED_V2_PRODUCTIVE_GENERATION';
const COACH_RETENTION_SOURCE = 'COACH_RETENTION_V1';

type ProductivePlanningIntent = 'DIET' | 'WORKOUT' | 'BOTH';

type ActiveCycle = CoachProfileAcquisitionCycle | null;

type ResponseContextState = 'CONTEXTUAL' | 'FENCED' | 'NOT_CONTEXTUAL';

type PreselectedProfileQuestion = Readonly<{
  readonly selectedProfileField: ProfileAcquisitionField;
  readonly logicalTurn: number;
}>;

type PreparedProfileQuestion = Readonly<{
  readonly specification: ProfileQuestionSpecification;
  readonly logicalTurn: number;
}>;

@Injectable()
export class ProfileAcquisitionInternalRolloutService {
  private readonly logger = new Logger(
    ProfileAcquisitionInternalRolloutService.name,
  );
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventBus: EventBusService,
    private readonly config: ProfileAcquisitionOperationalConfigService,
    private readonly eligibility: ProfileAcquisitionInternalEligibilityService,
    private readonly runtime: ProfileAcquisitionRuntimeService,
    private readonly questionSpecifications: ProfileQuestionSpecificationService,
    private readonly questionRealizer: ProfileQuestionRealizerService,
    private readonly answerRecognizer: ProfileAnswerRecognizerService,
    private readonly mutationFactory: CoachProfileMutationCommandFactoryService,
    private readonly mutationService: CoachProfileMutationService,
    private readonly cycleService: ProfileAcquisitionCycleService,
    @Optional()
    private readonly authorization?: ProfileAcquisitionAuthorizationService,
  ) {}

  private async evaluateAccess(userId: string) {
    if (this.config.get().mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE)
      return {
        internal: false,
        eligible: !!(await this.authorization?.isAllowed(userId)),
      };
    return this.eligibility.evaluate(userId);
  }

  /** A post-failure fact is not permission to retry a terminal AI operation. */
  async captureFailedWorkoutFrequency(input: {
    userId: string;
    conversationId: string;
    messageId: string;
    text: string;
    receivedAt: Date;
    replyToExternalMessageId: string | null;
  }): Promise<string | null> {
    if (
      input.replyToExternalMessageId ||
      !isWritingAcquisitionMode(this.config.get().mode)
    )
      return null;
    const answer = this.answerRecognizer.recognize(
      this.questionSpecifications.forField(
        CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
        'MISSING_CONTEXTUAL_FIELD',
      ),
      input.text,
    );
    if (
      answer.disposition !== 'RECOGNIZED' ||
      typeof answer.value !== 'number' ||
      answer.field !== CoachProfileAcquisitionField.WEEKLY_FREQUENCY
    )
      return null;
    if (
      await this.prisma.coachProfileAcquisitionCycle.findFirst({
        where: {
          userId: input.userId,
          active: true,
        },
        select: { id: true },
      })
    )
      return null;
    const access = await this.evaluateAccess(input.userId);
    if (
      !access.eligible ||
      (this.config.get().mode === PROFILE_ACQUISITION_MODE.INTERNAL &&
        !access.internal)
    )
      return null;
    const current = await this.prisma.message.findFirst({
      where: {
        id: input.messageId,
        conversationId: input.conversationId,
        conversation: { userId: input.userId },
        direction: MessageDirection.INBOUND,
        type: MessageType.TEXT,
      },
      select: { id: true, content: true, timestamp: true },
    });
    if (
      !current ||
      current.content !== input.text ||
      current.timestamp.getTime() !== input.receivedAt.getTime()
    )
      return null;
    const job = await this.prisma.aIJob.findFirst({
      where: {
        userId: input.userId,
        type: 'WORKOUT',
        createdAt: {
          gte: new Date(input.receivedAt.getTime() - 24 * 60 * 60 * 1000),
          lte: input.receivedAt,
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (!job || job.status !== 'FAILED') return null;
    const frozen = workoutDurableContinuation(job.result);
    if (!frozen || frozen.ownership.userId !== input.userId) return null;
    const sourceId =
      frozen.executionContext?.sourceMessageId ??
      frozen.generationInput.currentRequest?.requestId;
    if (!sourceId?.trim()) return null;
    const source = await this.prisma.message.findFirst({
      where: {
        id: sourceId,
        conversationId: input.conversationId,
        conversation: { userId: input.userId },
        timestamp: { lte: input.receivedAt },
      },
      select: { id: true },
    });
    if (!source || source.id !== sourceId) return null;
    const latest = await this.prisma.scheduledMessage.findFirst({
      where: {
        userId: input.userId,
        conversationId: input.conversationId,
        status: ScheduledMessageStatus.SENT,
        sentAt: { lt: input.receivedAt },
      },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    if (!latest?.sentAt) return null;
    // UUIDs cannot disambiguate simultaneous deliveries. All messages at the
    // latest delivery instant must belong to the same failed workout request.
    const delivered = await this.prisma.scheduledMessage.findMany({
      where: {
        userId: input.userId,
        conversationId: input.conversationId,
        status: ScheduledMessageStatus.SENT,
        sentAt: latest.sentAt,
      },
      select: { context: true },
    });
    if (
      !delivered.length ||
      delivered.some(
        ({ context }) =>
          !context ||
          typeof context !== 'object' ||
          Array.isArray(context) ||
          context.intent !== 'WORKOUT' ||
          context.sourceMessageId !== sourceId,
      )
    )
      return null;
    const command = this.mutationFactory.create({
      userId: input.userId,
      answer,
      source: CoachProfileValueSource.USER_REPORTED,
      referenceDate: input.receivedAt.toISOString(),
      sourceOperationKey: input.messageId,
      reason: 'PROFILE_UPDATE',
    });
    if (!command) return null;
    const result = await this.mutationService.execute(command);
    if (
      ['REJECTED', 'CONFLICT', 'REQUIRES_CONFIRMATION'].includes(result.status)
    )
      return 'Não consegui registrar essa frequência com segurança. Para retomar a coleta, diga “quero treinar 3 vezes por semana”, usando a frequência desejada. Nenhum novo treino foi gerado.';
    return `Registrei ${answer.value} treinos por semana. Os dados do seu pedido estão preservados, mas a geração anterior falhou. Para autorizar uma nova tentativa, diga “monte meu treino”.`;
  }

  async requestWorkoutClarification(input: {
    readonly userId: string;
    readonly sourceMessageId: string;
    readonly referenceDate: Date;
    readonly originalRequestMessageId?: string;
    readonly conversationContext?: ProfileAcquisitionConversationContext;
    readonly preselectedQuestion?: PreselectedProfileQuestion;
  }): Promise<ProfileAcquisitionRolloutResult> {
    return this.requestProductiveClarification({
      ...input,
      intent: 'WORKOUT',
    });
  }

  async requestProductiveClarification(input: {
    readonly userId: string;
    readonly sourceMessageId: string;
    readonly referenceDate: Date;
    readonly originalRequestMessageId?: string;
    readonly conversationContext?: ProfileAcquisitionConversationContext;
    readonly intent: ProductivePlanningIntent;
    readonly preselectedQuestion?: PreselectedProfileQuestion;
  }): Promise<ProfileAcquisitionRolloutResult> {
    const source = await this.prisma.message.findFirst({
      where: {
        id: input.sourceMessageId,
        direction: MessageDirection.INBOUND,
        type: MessageType.TEXT,
        conversation: { userId: input.userId },
      },
      select: {
        id: true,
        conversationId: true,
        replyToExternalMessageId: true,
        content: true,
      },
    });
    if (!source) {
      return this.rolloutResult(
        true,
        false,
        'MESSAGE_NOT_FOUND',
        this.config.get().mode,
      );
    }
    const preparedPreselectedQuestion = input.preselectedQuestion
      ? this.preparePreselectedQuestion(input.preselectedQuestion)
      : undefined;
    if (input.preselectedQuestion && !preparedPreselectedQuestion) {
      return this.rolloutResult(
        true,
        false,
        'ROLLOUT_FAILURE',
        this.config.get().mode,
      );
    }
    const inlineFacts =
      input.intent === 'DIET'
        ? undefined
        : productiveWorkoutProfileFacts(source.content ?? '');
    const conversationContext =
      input.intent === 'DIET'
        ? input.conversationContext
        : productiveWorkoutProfileFacts(
            source.content ?? '',
            input.conversationContext,
          );
    const dispatched = await this.dispatchQuestion(
      {
        userId: input.userId,
        conversationId: source.conversationId,
        sourceMessageId: source.id,
        sentAt: input.referenceDate,
        replyToExternalMessageId: source.replyToExternalMessageId,
      },
      this.config.get().mode,
      input.intent === 'WORKOUT'
        ? PROFILE_ACQUISITION_INTENT.WORKOUT_PLAN_REQUEST
        : input.intent === 'DIET'
          ? PROFILE_ACQUISITION_INTENT.DIET_PLAN_REQUEST
          : PROFILE_ACQUISITION_INTENT.COMBINED_PLAN_REQUEST,
      `${this.productiveOrigin(input.intent)}:${input.originalRequestMessageId ?? input.sourceMessageId}`,
      conversationContext,
      this.inlineFactsSatisfyQuestion(preparedPreselectedQuestion, inlineFacts)
        ? undefined
        : (preparedPreselectedQuestion ?? undefined),
    );
    if (
      dispatched.cycleId !== null &&
      dispatched.reason !== 'ROLLOUT_FAILURE' &&
      isWritingAcquisitionMode(this.config.get().mode) &&
      (inlineFacts?.environment || inlineFacts?.weeklyFrequency) &&
      (await this.acquisitionAuthorizedForSource(
        {
          userId: input.userId,
          conversationId: source.conversationId,
          sourceMessageId: source.id,
        },
        this.config.get().mode,
      ))
    ) {
      for (const [field, fact] of [
        [
          CoachProfileAcquisitionField.TRAINING_ENVIRONMENT,
          inlineFacts?.environment,
        ],
        [
          CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
          inlineFacts?.weeklyFrequency,
        ],
      ] as const) {
        if (!fact || fact.evidence !== 'EXPLICIT') continue;
        const answer = this.answerRecognizer.recognize(
          this.questionSpecifications.forField(
            field,
            'MISSING_CONTEXTUAL_FIELD',
          ),
          String(fact.value),
        );
        const command = this.mutationFactory.create({
          userId: input.userId,
          answer,
          source: CoachProfileValueSource.USER_REPORTED,
          referenceDate: input.referenceDate.toISOString(),
          sourceOperationKey: `productive-inline:${source.id}:${field}`,
          reason: 'PROFILE_UPDATE',
        });
        if (command) {
          try {
            await this.mutationService.execute(command);
          } catch (error: unknown) {
            const metadata = {
              event: 'PRODUCTIVE_INLINE_PERSISTENCE_FAILED',
              sourceMessageId: source.id,
              field,
              operationKey: command.operationKey,
            };
            this.logger.error(
              metadata,
              error instanceof Error ? error.stack : String(error),
            );
            try {
              await this.audit(
                input.userId,
                dispatched.cycleId ?? null,
                metadata,
              );
            } catch (auditError: unknown) {
              this.logger.error(
                'PRODUCTIVE_INLINE_FAILURE_AUDIT_FAILED',
                auditError instanceof Error
                  ? auditError.stack
                  : String(auditError),
              );
            }
          }
        }
      }
    }
    return dispatched;
  }

  async authorizeQuestionSend(outboundMessageId: string): Promise<boolean> {
    const operational = this.config.get();
    const outbound = await this.prisma.outboundMessage.findUnique({
      where: { id: outboundMessageId },
      select: {
        id: true,
        userId: true,
        conversationId: true,
        sourceMessageId: true,
        responseType: true,
      },
    });
    if (
      !outbound ||
      outbound.responseType !== ResponseType.PROFILE_ACQUISITION
    ) {
      return false;
    }
    const authorized = await this.acquisitionAuthorizedForSource(
      outbound,
      operational.mode,
    );
    if (authorized) return true;

    const cancelledAt = new Date();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.outboundMessage.updateMany({
        where: {
          id: outbound.id,
          status: {
            in: [OutboundMessageStatus.PENDING, OutboundMessageStatus.FAILED],
          },
        },
        data: {
          status: OutboundMessageStatus.FAILED,
          failedAt: cancelledAt,
          leaseExpiresAt: null,
          errorMessage: 'PROFILE_ACQUISITION_DISABLED',
        },
      });
      await transaction.coachProfileAcquisitionCycle.updateMany({
        where: {
          userId: outbound.userId,
          sourceMessageId: outbound.sourceMessageId,
          active: true,
          askedAt: null,
        },
        data: {
          active: false,
          status: CoachProfileAcquisitionCycleStatus.CANCELLED,
          completedAt: cancelledAt,
          resultCode: 'ROLLOUT_DISABLED_BEFORE_SEND',
        },
      });
    });
    return false;
  }

  async afterOutboundSent(
    outboundMessageId: string,
  ): Promise<ProfileAcquisitionRolloutResult> {
    const operational = this.config.get();
    try {
      const outbound = await this.prisma.outboundMessage.findUnique({
        where: { id: outboundMessageId },
        select: {
          id: true,
          userId: true,
          conversationId: true,
          sourceMessageId: true,
          responseType: true,
          status: true,
          sentAt: true,
        },
      });
      if (!outbound) {
        return this.rolloutResult(
          true,
          false,
          'OUTBOUND_NOT_FOUND',
          operational.mode,
        );
      }
      if (
        operational.mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE &&
        !(await this.authorization?.isAllowed(outbound.userId))
      )
        return this.rolloutResult(
          true,
          false,
          'USER_NOT_ELIGIBLE',
          operational.mode,
        );
      if (
        (outbound.status !== OutboundMessageStatus.SENT &&
          outbound.status !== OutboundMessageStatus.DELIVERED) ||
        !outbound.sentAt
      ) {
        return this.rolloutResult(
          true,
          false,
          'OUTBOUND_NOT_SENT',
          operational.mode,
        );
      }
      const sentAt = outbound.sentAt;
      const sentOutbound = Object.freeze({ ...outbound, sentAt });
      const productiveCycle = await this.findCycleForOutbound(outbound, true);
      {
        if (!isWritingAcquisitionMode(operational.mode)) {
          return this.rolloutResult(false, false, 'MODE_OFF', operational.mode);
        }
        const access = await this.evaluateAccess(outbound.userId);
        if (
          operational.mode === PROFILE_ACQUISITION_MODE.INTERNAL &&
          !access.internal
        ) {
          return this.rolloutResult(
            true,
            false,
            'USER_NOT_INTERNAL',
            operational.mode,
          );
        }
        if (!access.eligible) {
          return this.rolloutResult(
            true,
            false,
            'USER_NOT_ELIGIBLE',
            operational.mode,
          );
        }
      }

      if (outbound.responseType === ResponseType.PROFILE_ACQUISITION) {
        const cycle =
          productiveCycle ?? (await this.findCycleForOutbound(outbound, false));
        return this.markPromptSent(sentOutbound, operational.mode, cycle);
      }
      if (outbound.responseType !== ResponseType.NUTRITION_ANALYSIS) {
        return this.rolloutResult(
          true,
          false,
          'OUTBOUND_NOT_ELIGIBLE',
          operational.mode,
        );
      }

      return this.dispatchQuestion(sentOutbound, operational.mode);
    } catch {
      return this.rolloutResult(
        true,
        false,
        'ROLLOUT_FAILURE',
        operational.mode,
      );
    }
  }

  async afterCoachResponseSent(input: {
    readonly userId: string;
    readonly sourceMessageId: string;
    readonly intent: 'DIET' | 'WORKOUT' | 'BOTH' | 'UNKNOWN';
    readonly sentAt: Date;
  }): Promise<ProfileAcquisitionRolloutResult> {
    const operational = this.config.get();
    if (!isWritingAcquisitionMode(operational.mode)) {
      return this.rolloutResult(false, false, 'MODE_OFF', operational.mode);
    }
    try {
      const intent = this.profileIntent(input.intent);
      if (!intent) {
        return this.rolloutResult(
          true,
          false,
          'OUTBOUND_NOT_ELIGIBLE',
          operational.mode,
        );
      }
      const access = await this.evaluateAccess(input.userId);
      if (
        operational.mode === PROFILE_ACQUISITION_MODE.INTERNAL &&
        !access.internal
      ) {
        return this.rolloutResult(
          true,
          false,
          'USER_NOT_INTERNAL',
          operational.mode,
        );
      }
      if (!access.eligible) {
        return this.rolloutResult(
          true,
          false,
          'USER_NOT_ELIGIBLE',
          operational.mode,
        );
      }
      const source = await this.prisma.message.findFirst({
        where: {
          id: input.sourceMessageId,
          direction: MessageDirection.INBOUND,
          type: MessageType.TEXT,
          conversation: { userId: input.userId },
        },
        select: {
          id: true,
          conversationId: true,
        },
      });
      if (!source) {
        return this.rolloutResult(
          true,
          false,
          'MESSAGE_NOT_FOUND',
          operational.mode,
        );
      }
      return this.dispatchQuestion(
        {
          userId: input.userId,
          conversationId: source.conversationId,
          sourceMessageId: source.id,
          sentAt: input.sentAt,
        },
        operational.mode,
        intent,
      );
    } catch {
      return this.rolloutResult(
        true,
        false,
        'ROLLOUT_FAILURE',
        operational.mode,
      );
    }
  }

  /**
   * True when a delivered profile question is open and this message answers it.
   * Read-only: capture stays in captureActiveResponse.
   */
  async answersActiveQuestion(input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly content: string;
    readonly receivedAt: Date;
  }): Promise<boolean> {
    if (!isWritingAcquisitionMode(this.config.get().mode)) return false;
    const cycle = await this.prisma.coachProfileAcquisitionCycle.findFirst({
      where: {
        userId: input.userId,
        active: true,
        askedAt: { not: null, lte: input.receivedAt },
        expiresAt: { gt: input.receivedAt },
      },
      orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
    });
    if (
      !cycle ||
      !(await this.cycleBelongsToConversation(cycle, input.conversationId))
    )
      return false;
    if (
      cycle.status === CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING
    )
      return ['CONFIRMED', 'REJECTED', 'DEFERRED'].includes(
        this.answerRecognizer.recognizeConfirmation(input.content).disposition,
      );
    const question = this.questionSpecifications.forField(
      cycle.field,
      'MISSING_CONTEXTUAL_FIELD',
    );
    return (
      !!question &&
      this.answerRecognizer.recognize(question, input.content).disposition ===
        'RECOGNIZED'
    );
  }

  async captureActiveResponse(input: {
    readonly userId: string;
    readonly messageId: string;
  }): Promise<ProfileAcquisitionCaptureResult> {
    const operational = this.config.get();
    if (
      operational.mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE &&
      !(await this.authorization?.isAllowed(input.userId))
    )
      return this.captureResult(false, false, false, 'USER_NOT_ELIGIBLE');
    const productiveCycle =
      await this.prisma.coachProfileAcquisitionCycle.findFirst({
        where: {
          userId: input.userId,
          active: true,
          OR: this.productiveOriginWhere(),
        },
        orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
      });
    if (!isWritingAcquisitionMode(operational.mode)) {
      return this.captureResult(false, false, false, 'MODE_OFF');
    }

    try {
      {
        const access = await this.evaluateAccess(input.userId);
        if (
          operational.mode === PROFILE_ACQUISITION_MODE.INTERNAL &&
          !access.internal
        ) {
          return this.captureResult(false, false, false, 'USER_NOT_INTERNAL');
        }
        if (!access.eligible) {
          return this.captureResult(false, false, false, 'USER_NOT_ELIGIBLE');
        }
      }
      const message = await this.prisma.message.findFirst({
        where: {
          id: input.messageId,
          direction: MessageDirection.INBOUND,
          type: MessageType.TEXT,
          conversation: { userId: input.userId },
        },
        select: {
          id: true,
          content: true,
          timestamp: true,
          conversationId: true,
          replyToExternalMessageId: true,
        },
      });
      if (!message) {
        return this.captureResult(false, false, false, 'MESSAGE_NOT_FOUND');
      }
      const token = this.responseToken(message.id);
      const cycle =
        productiveCycle ?? (await this.findActiveCycle(input.userId));
      if (!cycle) {
        const duplicate =
          await this.prisma.coachProfileAcquisitionCycle.findFirst({
            where: {
              userId: input.userId,
              resultCode: { endsWith: token },
            },
            select: { id: true, field: true },
          });
        return duplicate
          ? this.captureResult(
              true,
              true,
              true,
              'DUPLICATE',
              duplicate.id,
              duplicate.field,
            )
          : this.captureResult(false, false, false, 'NO_ACTIVE_QUESTION');
      }
      if (
        cycle.userId !== input.userId ||
        !cycle.active ||
        !(await this.cycleBelongsToConversation(cycle, message.conversationId))
      ) {
        return this.captureResult(false, false, false, 'NO_ACTIVE_QUESTION');
      }
      if (!cycle.askedAt) {
        return this.captureResult(
          false,
          false,
          false,
          'QUESTION_NOT_SENT',
          cycle.id,
          cycle.field,
        );
      }
      if (cycle.expiresAt <= message.timestamp) {
        await this.cycleService.complete({
          userId: input.userId,
          cycleId: cycle.id,
          outcome: 'CANCELLED',
          resultCode: 'EXPIRED:' + token,
          referenceDate: message.timestamp.toISOString(),
        });
        await this.audit(input.userId, cycle.id, {
          event: 'QUESTION_EXPIRED',
          field: cycle.field,
        });
        return this.captureResult(
          false,
          false,
          false,
          'QUESTION_EXPIRED',
          cycle.id,
          cycle.field,
        );
      }
      if (cycle.resultCode?.endsWith(token)) {
        return this.captureResult(
          true,
          true,
          true,
          'DUPLICATE',
          cycle.id,
          cycle.field,
        );
      }

      return cycle.status ===
        CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING
        ? this.captureConfirmation(cycle, message)
        : this.captureAnswer(cycle, message);
    } catch {
      return this.captureResult(false, false, false, 'ROLLOUT_FAILURE');
    }
  }

  /** Same authorization used for sending: scoped productive cycle or eligible internal user. */
  private async acquisitionAuthorizedForSource(
    source: {
      readonly userId: string;
      readonly conversationId: string;
      readonly sourceMessageId: string;
    },
    mode: ProfileAcquisitionMode,
  ): Promise<boolean> {
    if (mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE) {
      if (!(await this.authorization?.isAllowed(source.userId))) return false;
      const cycle = await this.findCycleForOutbound(source, false);
      return cycle?.userId === source.userId;
    }
    if (mode !== PROFILE_ACQUISITION_MODE.INTERNAL) return false;
    const access = await this.eligibility.evaluate(source.userId);
    return access.internal && access.eligible;
  }

  private inlineFactsSatisfyQuestion(
    question: PreparedProfileQuestion | null | undefined,
    facts: ProfileAcquisitionConversationContext | undefined,
  ): boolean {
    switch (question?.specification.field) {
      case CoachProfileAcquisitionField.TRAINING_ENVIRONMENT:
        return !!facts?.environment;
      case CoachProfileAcquisitionField.WEEKLY_FREQUENCY:
        return !!facts?.weeklyFrequency;
      case CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT:
        return !!facts?.equipment;
      default:
        return false;
    }
  }

  private async dispatchQuestion(
    outbound: {
      readonly userId: string;
      readonly conversationId: string;
      readonly sourceMessageId: string;
      readonly sentAt: Date;
      readonly replyToExternalMessageId?: string | null;
    },
    mode: ProfileAcquisitionMode,
    intent: ProfileAcquisitionIntent = PROFILE_ACQUISITION_INTENT.DIET_PLAN_REQUEST,
    origin = ROLLOUT_ORIGIN,
    conversationContext: ProfileAcquisitionConversationContext = Object.freeze(
      {},
    ),
    preselectedQuestion?: PreparedProfileQuestion,
  ): Promise<ProfileAcquisitionRolloutResult> {
    if (!isWritingAcquisitionMode(mode))
      return this.rolloutResult(false, false, 'MODE_OFF', mode);
    if (
      mode === PROFILE_ACQUISITION_MODE.INTERNAL &&
      !(await this.eligibility.evaluate(outbound.userId)).eligible
    )
      return this.rolloutResult(true, false, 'USER_NOT_ELIGIBLE', mode);
    if (
      mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE &&
      !(await this.authorization?.isAllowed(outbound.userId))
    )
      return this.rolloutResult(true, false, 'USER_NOT_ELIGIBLE', mode);
    await this.cycleService.expireActiveIfNeeded({
      userId: outbound.userId,
      referenceDate: outbound.sentAt.toISOString(),
      resultCode: 'EXPIRED:' + this.responseToken(outbound.sourceMessageId),
    });
    const active = await this.findActiveCycle(outbound.userId);
    let activeToSupersede: NonNullable<ActiveCycle> | null = null;

    if (active) {
      if (
        active.sourceMessageId === outbound.sourceMessageId &&
        !active.askedAt
      ) {
        const specification = this.questionSpecifications.forField(
          active.field,
          'MISSING_CONTEXTUAL_FIELD',
        );
        const question = this.questionRealizer.realize(specification);
        await this.publishQuestion({
          userId: outbound.userId,
          conversationId: outbound.conversationId,
          sourceMessageId: outbound.sourceMessageId,
          content: question.text,
        });
        return this.rolloutResult(
          true,
          true,
          'QUESTION_RESUMED',
          mode,
          active.id,
          active.field,
        );
      }

      const canSupersede = await this.shouldSupersedeActiveCycle(
        active,
        outbound,
        origin,
      );

      if (canSupersede) {
        activeToSupersede = active;
      } else {
        await this.audit(outbound.userId, active.id, {
          event: 'QUESTION_IGNORED',
          field: active.field,
          reason: 'QUESTION_ALREADY_ACTIVE',
        });
        return this.rolloutResult(
          true,
          false,
          'QUESTION_ALREADY_ACTIVE',
          mode,
          active.id,
          active.field,
        );
      }
    }

    let specification: ProfileQuestionSpecification;
    let logicalTurn: number;
    if (preselectedQuestion) {
      specification = preselectedQuestion.specification;
      logicalTurn = preselectedQuestion.logicalTurn;
    } else {
      const runtime = await this.runtime.evaluate(
        outbound.userId,
        outbound.sentAt,
        intent,
        conversationContext,
      );
      if (!runtime.evaluation.canAsk || !runtime.specification) {
        const reason = this.runtimeReason(runtime.evaluation.reason);
        await this.audit(outbound.userId, null, {
          event: 'QUESTION_IGNORED',
          reason,
        });
        return this.rolloutResult(true, false, reason, mode);
      }
      specification = runtime.specification;
      logicalTurn = runtime.evaluation.logicalTurn;
    }
    const question = this.questionRealizer.realize(specification);
    const operationKey = this.operationKey([
      origin,
      outbound.userId,
      outbound.sourceMessageId,
      specification.field,
      String(specification.version),
    ]);
    const expiresAt = new Date(
      outbound.sentAt.getTime() +
        this.config.get().questionExpirationHours * 60 * 60 * 1_000,
    );
    const prepareCommand = Object.freeze({
      userId: outbound.userId,
      specification,
      logicalTurn,
      origin,
      operationKey,
      referenceDate: outbound.sentAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      sourceMessageId: outbound.sourceMessageId,
    });

    const prepared = activeToSupersede
      ? await this.cycleService.supersedeActiveAndPrepare({
          expectedActiveCycleId: activeToSupersede.id,
          expectedActiveCycleUpdatedAt: activeToSupersede.updatedAt,
          command: prepareCommand,
        })
      : await this.cycleService.prepare(prepareCommand);

    if (
      !prepared.cycleId ||
      (prepared.status !== 'CREATED' &&
        prepared.status !== 'EXPIRED_PREVIOUS' &&
        prepared.status !== 'DUPLICATE')
    ) {
      return this.rolloutResult(
        true,
        false,
        prepared.status === 'QUESTION_ALREADY_ACTIVE'
          ? 'QUESTION_ALREADY_ACTIVE'
          : 'ROLLOUT_FAILURE',
        mode,
        prepared.cycleId,
        specification.field,
      );
    }

    try {
      await this.publishQuestion({
        userId: outbound.userId,
        conversationId: outbound.conversationId,
        sourceMessageId: outbound.sourceMessageId,
        content: question.text,
      });
    } catch (error: unknown) {
      await this.cycleService.complete({
        userId: outbound.userId,
        cycleId: prepared.cycleId,
        outcome: 'CANCELLED',
        resultCode: 'OUTBOUND_PERSISTENCE_FAILED',
        referenceDate: outbound.sentAt.toISOString(),
      });
      throw error;
    }

    return this.rolloutResult(
      true,
      true,
      'QUESTION_PREPARED',
      mode,
      prepared.cycleId,
      specification.field,
    );
  }

  private preparePreselectedQuestion(
    input: PreselectedProfileQuestion,
  ): PreparedProfileQuestion | null {
    if (!Number.isInteger(input.logicalTurn) || input.logicalTurn < 0) {
      return null;
    }
    const specification = this.questionSpecifications.fromSelectedField(
      input.selectedProfileField,
    );
    return specification
      ? Object.freeze({ specification, logicalTurn: input.logicalTurn })
      : null;
  }

  private async markPromptSent(
    outbound: {
      readonly userId: string;
      readonly sourceMessageId: string;
      readonly sentAt: Date;
    },
    mode: ProfileAcquisitionMode,
    cycle: ActiveCycle,
  ): Promise<ProfileAcquisitionRolloutResult> {
    if (!cycle) {
      return this.rolloutResult(true, false, 'NO_ACTIVE_QUESTION', mode);
    }
    if (
      cycle.status ===
        CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING &&
      this.confirmationSourceMatches(cycle, outbound.sourceMessageId)
    ) {
      await this.audit(outbound.userId, cycle.id, {
        event: 'CONFIRMATION_QUESTION_SENT',
        field: cycle.field,
      });
      return this.rolloutResult(
        true,
        false,
        'CONFIRMATION_REQUESTED',
        mode,
        cycle.id,
        cycle.field,
      );
    }
    await this.cycleService.markAsked({
      userId: outbound.userId,
      cycleId: cycle.id,
      askedAt: outbound.sentAt.toISOString(),
    });
    return this.rolloutResult(
      true,
      false,
      'QUESTION_PREPARED',
      mode,
      cycle.id,
      cycle.field,
    );
  }

  private async captureAnswer(
    cycle: NonNullable<ActiveCycle>,
    message: {
      readonly id: string;
      readonly content: string;
      readonly timestamp: Date;
      readonly conversationId: string;
      readonly replyToExternalMessageId: string | null;
    },
  ): Promise<ProfileAcquisitionCaptureResult> {
    // Only the two forced modality questions restore a non-default specification.
    const modalityPrompt =
      cycle.field === CoachProfileAcquisitionField.TRAINING_MODALITY &&
      modalityPromptKind(cycle.questionKind) !== null;
    const specification = modalityPrompt
      ? this.questionSpecifications.forCycle(cycle.field, cycle.questionKind)
      : this.questionSpecifications.forField(
          cycle.field,
          'MISSING_CONTEXTUAL_FIELD',
        );
    const answer = modalityPrompt
      ? this.answerRecognizer.recognizeModalityPrompt(
          specification,
          message.content,
        )
      : this.answerRecognizer.recognize(specification, message.content);
    if (!(await this.responseIsContextual(cycle, message))) {
      return this.captureResult(
        false,
        false,
        false,
        'ANSWER_UNRELATED',
        cycle.id,
        cycle.field,
      );
    }
    if (answer.reasonCode === 'NOT_APPLICABLE') {
      return this.captureResult(
        false,
        false,
        false,
        'ANSWER_UNRELATED',
        cycle.id,
        cycle.field,
      );
    }
    const claim = await this.cycleService.claimResponse({
      userId: cycle.userId,
      cycleId: cycle.id,
      messageId: message.id,
      receivedAt: message.timestamp.toISOString(),
    });
    if (claim.status === 'DUPLICATE') {
      return this.captureResult(
        true,
        true,
        true,
        'DUPLICATE',
        cycle.id,
        cycle.field,
      );
    }
    if (claim.status !== 'CLAIMED' || !claim.claimCode) {
      return this.captureResult(
        claim.status === 'BUSY',
        false,
        false,
        claim.status === 'BUSY'
          ? 'CONCURRENT_RESPONSE'
          : claim.status === 'EXPIRED'
            ? 'QUESTION_EXPIRED'
            : 'QUESTION_NOT_SENT',
        cycle.id,
        cycle.field,
      );
    }

    try {
      // A frequency answers a different, explicit field. Preserve it through
      // the canonical mutation path while keeping the requested weekdays open.
      if (
        cycle.field === CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS &&
        this.isProductiveOrigin(cycle.origin)
      ) {
        const inlineFrequency = productiveWorkoutProfileFacts(
          message.content,
        ).weeklyFrequency;
        const frequency = this.answerRecognizer.recognize(
          this.questionSpecifications.forField(
            CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
            'MISSING_CONTEXTUAL_FIELD',
          ),
          answer.disposition === 'RECOGNIZED'
            ? inlineFrequency?.evidence === 'EXPLICIT'
              ? String(inlineFrequency.value)
              : ''
            : message.content,
        );
        if (
          frequency.disposition === 'RECOGNIZED' &&
          typeof frequency.value === 'number' &&
          frequency.field === CoachProfileAcquisitionField.WEEKLY_FREQUENCY
        ) {
          const command = this.mutationFactory.create({
            userId: cycle.userId,
            answer: frequency,
            source: CoachProfileValueSource.USER_REPORTED,
            referenceDate: message.timestamp.toISOString(),
            sourceOperationKey: message.id,
            reason: 'INITIAL_ANSWER',
          });
          const mutation = command
            ? await this.mutationService.execute(command)
            : null;
          if (
            mutation &&
            !['REJECTED', 'CONFLICT', 'REQUIRES_CONFIRMATION'].includes(
              mutation.status,
            )
          ) {
            if (answer.disposition === 'UNRELATED') {
              await this.publishQuestion({
                userId: cycle.userId,
                conversationId: message.conversationId,
                sourceMessageId: message.id,
                content: `Registrei ${frequency.value} treinos por semana. Em quais dias da semana você pode treinar?`,
              });
              await this.cycleService.releaseResponseClaim({
                userId: cycle.userId,
                cycleId: cycle.id,
                claimCode: claim.claimCode,
                previousResultCode:
                  'REPROMPT:' + this.responseToken(message.id),
              });
              return this.captureResult(
                true,
                false,
                true,
                'ANSWER_PERSISTED',
                cycle.id,
                cycle.field,
              );
            }
          }
        }
      }
      if (
        answer.disposition === 'INVALID' ||
        answer.disposition === 'UNRELATED' ||
        answer.disposition === 'UNKNOWN'
      ) {
        await this.publishQuestion({
          userId: cycle.userId,
          conversationId: message.conversationId,
          sourceMessageId: message.id,
          content:
            'Não consegui registrar sua resposta. ' +
            this.questionRealizer.realize(specification).text,
        });
        await this.cycleService.releaseResponseClaim({
          userId: cycle.userId,
          cycleId: cycle.id,
          claimCode: claim.claimCode,
          previousResultCode: 'REPROMPT:' + this.responseToken(message.id),
        });
        return this.captureResult(
          true,
          false,
          false,
          'ANSWER_INVALID',
          cycle.id,
          cycle.field,
        );
      }
      if (
        modalityPrompt &&
        (answer.disposition === 'DECLINED' || answer.disposition === 'DEFERRED')
      ) {
        // Declining a forced modality question never rewrites the saved modality.
        return this.closeModalityPrompt(cycle, message, specification, answer);
      }
      const command = this.mutationFactory.create({
        userId: cycle.userId,
        answer,
        source: CoachProfileValueSource.USER_REPORTED,
        referenceDate: message.timestamp.toISOString(),
        sourceOperationKey: message.id,
        reason: 'INITIAL_ANSWER',
      });
      if (!command) {
        await this.cycleService.releaseResponseClaim({
          userId: cycle.userId,
          cycleId: cycle.id,
          claimCode: claim.claimCode,
        });
        return this.captureResult(
          false,
          false,
          false,
          'ANSWER_INVALID',
          cycle.id,
          cycle.field,
        );
      }
      const mutation = await this.mutationService.execute(command);
      if (mutation.status === 'CONFLICT' || mutation.status === 'REJECTED') {
        await this.cycleService.releaseResponseClaim({
          userId: cycle.userId,
          cycleId: cycle.id,
          claimCode: claim.claimCode,
        });
        await this.audit(cycle.userId, cycle.id, {
          event: mutation.status,
          field: cycle.field,
          reason: mutation.reasonCode,
        });
        return this.captureResult(
          true,
          false,
          false,
          mutation.status === 'CONFLICT' ? 'CONFLICT' : 'ANSWER_INVALID',
          cycle.id,
          cycle.field,
        );
      }
      const token = this.responseToken(message.id);
      const outcome =
        answer.disposition === 'DECLINED'
          ? 'DECLINED'
          : answer.disposition === 'DEFERRED'
            ? 'DEFERRED'
            : 'ANSWERED';
      const reason =
        answer.disposition === 'DECLINED'
          ? 'ANSWER_DECLINED'
          : answer.disposition === 'DEFERRED'
            ? 'ANSWER_DEFERRED'
            : mutation.status === 'REQUIRES_CONFIRMATION'
              ? 'CONFIRMATION_REQUESTED'
              : 'ANSWER_PERSISTED';
      const completed = await this.cycleService.complete({
        userId: cycle.userId,
        cycleId: cycle.id,
        outcome,
        confirmationRequired: mutation.status === 'REQUIRES_CONFIRMATION',
        resultCode: outcome + ':' + token,
        referenceDate: message.timestamp.toISOString(),
      });
      if (
        completed.status !== 'COMPLETED' &&
        completed.status !== 'CONFIRMATION_PENDING'
      ) {
        return this.captureResult(
          true,
          true,
          false,
          'DUPLICATE',
          cycle.id,
          cycle.field,
        );
      }
      await this.audit(cycle.userId, cycle.id, {
        event: reason,
        field: cycle.field,
        responseMilliseconds: this.responseMilliseconds(cycle, message),
      });
      if (
        mutation.status === 'REQUIRES_CONFIRMATION' &&
        answer.disposition === 'RECOGNIZED' &&
        answer.value !== undefined
      ) {
        await this.publishConfirmation(cycle, message, specification, answer);
      } else {
        await this.refreshRuntime(cycle.userId, message.timestamp);
      }
      return this.captureResult(
        true,
        false,
        true,
        reason,
        cycle.id,
        cycle.field,
        reason === 'ANSWER_PERSISTED' && this.isProductiveOrigin(cycle.origin)
          ? message.id
          : undefined,
        this.productiveOriginalRequest(cycle.origin),
        this.productiveIntent(cycle.origin),
      );
    } catch (error: unknown) {
      await this.cycleService.releaseResponseClaim({
        userId: cycle.userId,
        cycleId: cycle.id,
        claimCode: claim.claimCode,
      });
      throw error;
    }
  }

  private async closeModalityPrompt(
    cycle: NonNullable<ActiveCycle>,
    message: {
      readonly id: string;
      readonly timestamp: Date;
      readonly conversationId: string;
    },
    specification: ProfileQuestionSpecification,
    answer: RecognizedProfileAnswer,
  ): Promise<ProfileAcquisitionCaptureResult> {
    const outcome = answer.disposition === 'DECLINED' ? 'DECLINED' : 'DEFERRED';
    const completed = await this.cycleService.complete({
      userId: cycle.userId,
      cycleId: cycle.id,
      outcome,
      confirmationRequired: false,
      resultCode: outcome + ':' + this.responseToken(message.id),
      referenceDate: message.timestamp.toISOString(),
    });
    if (completed.status !== 'COMPLETED')
      return this.captureResult(
        true,
        true,
        false,
        'DUPLICATE',
        cycle.id,
        cycle.field,
      );
    await this.publishQuestion({
      userId: cycle.userId,
      conversationId: message.conversationId,
      sourceMessageId: message.id,
      content:
        specification.questionKind === 'WALKING_OFFER'
          ? 'Tudo bem. Quando você conseguir correr um pouco sem parar, me diga quantos km e eu monto o plano de corrida.'
          : 'Tudo bem. Quando quiser, me diga o tipo de treino: academia, crossfit, corrida na rua ou treino em casa.',
    });
    await this.audit(cycle.userId, cycle.id, {
      event: outcome === 'DECLINED' ? 'ANSWER_DECLINED' : 'ANSWER_DEFERRED',
      field: cycle.field,
    });
    return this.captureResult(
      true,
      false,
      false,
      outcome === 'DECLINED' ? 'ANSWER_DECLINED' : 'ANSWER_DEFERRED',
      cycle.id,
      cycle.field,
    );
  }

  private async captureConfirmation(
    cycle: NonNullable<ActiveCycle>,
    message: {
      readonly id: string;
      readonly content: string;
      readonly timestamp: Date;
      readonly conversationId: string;
      readonly replyToExternalMessageId: string | null;
    },
  ): Promise<ProfileAcquisitionCaptureResult> {
    if (!(await this.responseIsContextual(cycle, message))) {
      return this.captureResult(
        false,
        false,
        false,
        'QUESTION_NOT_SENT',
        cycle.id,
        cycle.field,
      );
    }
    const confirmation = this.answerRecognizer.recognizeContextualConfirmation(
      cycle.field,
      message.content,
    );
    if (confirmation.disposition === 'NOT_APPLICABLE') {
      return this.captureResult(
        false,
        false,
        false,
        'ANSWER_UNRELATED',
        cycle.id,
        cycle.field,
      );
    }
    const claim = await this.cycleService.claimResponse({
      userId: cycle.userId,
      cycleId: cycle.id,
      messageId: message.id,
      receivedAt: message.timestamp.toISOString(),
    });
    if (claim.status !== 'CLAIMED' || !claim.claimCode) {
      return this.captureResult(
        claim.status === 'DUPLICATE' || claim.status === 'BUSY',
        claim.status === 'DUPLICATE',
        claim.status === 'DUPLICATE',
        claim.status === 'DUPLICATE' ? 'DUPLICATE' : 'CONCURRENT_RESPONSE',
        cycle.id,
        cycle.field,
      );
    }

    try {
      const token = this.responseToken(message.id);
      if (
        confirmation.disposition === 'INVALID' ||
        confirmation.disposition === 'UNRELATED'
      ) {
        await this.repromptConfirmation(cycle, message);
        return this.captureResult(
          true,
          false,
          false,
          'CONFIRMATION_REQUESTED',
          cycle.id,
          cycle.field,
        );
      }
      if (confirmation.disposition === 'DEFERRED') {
        await this.cycleService.complete({
          userId: cycle.userId,
          cycleId: cycle.id,
          outcome: 'DEFERRED',
          resultCode: 'DEFERRED:' + token,
          referenceDate: message.timestamp.toISOString(),
        });
        return this.captureResult(
          true,
          false,
          false,
          'ANSWER_DEFERRED',
          cycle.id,
          cycle.field,
        );
      }
      const mutation = await this.mutationService.resolvePendingConfirmation({
        userId: cycle.userId,
        field: cycle.field,
        action:
          confirmation.disposition === 'CORRECTED_VALUE'
            ? 'CORRECT'
            : confirmation.disposition === 'CONFIRMED' ||
                confirmation.disposition === 'CONFIRMED_VALUE'
              ? 'CONFIRM'
              : 'REJECT',
        ...('value' in confirmation
          ? { replacementValue: confirmation.value }
          : {}),
        referenceDate: message.timestamp.toISOString(),
        sourceOperationKey: message.id,
      });
      if (mutation.status === 'CONFLICT' || mutation.status === 'REJECTED') {
        await this.cycleService.releaseResponseClaim({
          userId: cycle.userId,
          cycleId: cycle.id,
          claimCode: claim.claimCode,
          previousResultCode: cycle.resultCode,
        });
        await this.audit(cycle.userId, cycle.id, {
          event: 'CONFIRMATION_CONFLICT',
          field: cycle.field,
          reason: mutation.reasonCode,
        });
        return this.captureResult(
          true,
          false,
          false,
          mutation.status === 'CONFLICT' ? 'CONFLICT' : 'ANSWER_INVALID',
          cycle.id,
          cycle.field,
        );
      }
      if (
        confirmation.disposition === 'CORRECTED_VALUE' &&
        mutation.status === 'REQUIRES_CONFIRMATION'
      ) {
        await this.repromptConfirmation(cycle, message, confirmation.value);
        return this.captureResult(
          true,
          false,
          true,
          'CONFIRMATION_REQUESTED',
          cycle.id,
          cycle.field,
        );
      }
      const confirmed =
        confirmation.disposition === 'CONFIRMED' ||
        confirmation.disposition === 'CONFIRMED_VALUE' ||
        confirmation.disposition === 'CORRECTED_VALUE';
      const completed = await this.cycleService.complete({
        userId: cycle.userId,
        cycleId: cycle.id,
        outcome: confirmed ? 'CONFIRMED' : 'CANCELLED',
        resultCode: (confirmed ? 'CONFIRMED:' : 'REJECTED:') + token,
        referenceDate: message.timestamp.toISOString(),
      });
      if (completed.status !== 'COMPLETED') {
        return this.captureResult(
          true,
          completed.status === 'ALREADY_CLOSED',
          false,
          'DUPLICATE',
          cycle.id,
          cycle.field,
        );
      }
      await this.audit(cycle.userId, cycle.id, {
        event: confirmed ? 'CONFIRMATION_COMPLETED' : 'CONFIRMATION_REJECTED',
        field: cycle.field,
        responseMilliseconds: this.responseMilliseconds(cycle, message),
      });
      await this.refreshRuntime(cycle.userId, message.timestamp);
      return this.captureResult(
        true,
        false,
        confirmed,
        confirmed ? 'CONFIRMATION_COMPLETED' : 'CONFIRMATION_REJECTED',
        cycle.id,
        cycle.field,
        confirmed && this.isProductiveOrigin(cycle.origin)
          ? message.id
          : undefined,
        this.productiveOriginalRequest(cycle.origin),
        this.productiveIntent(cycle.origin),
      );
    } catch (error: unknown) {
      await this.cycleService.releaseResponseClaim({
        userId: cycle.userId,
        cycleId: cycle.id,
        claimCode: claim.claimCode,
        previousResultCode: cycle.resultCode,
      });
      throw error;
    }
  }

  private async repromptConfirmation(
    cycle: NonNullable<ActiveCycle>,
    message: {
      readonly id: string;
      readonly conversationId: string;
      readonly timestamp: Date;
    },
    value?: import('./profile-acquisition.contract').RecognizedProfileValue,
  ): Promise<void> {
    const specification = this.questionSpecifications.forField(
      cycle.field,
      'CONFIRMATION_REQUIRED',
    );
    const content =
      (value === undefined ? 'Não consegui confirmar sua resposta. ' : '') +
      this.questionRealizer.realizeConfirmation(
        specification,
        value ?? 'o valor informado',
      ).text;
    await this.publishQuestion({
      userId: cycle.userId,
      conversationId: message.conversationId,
      sourceMessageId: message.id,
      content,
    });
    await this.cycleService.complete({
      userId: cycle.userId,
      cycleId: cycle.id,
      outcome: 'ANSWERED',
      resultCode: 'ANSWERED:' + this.responseToken(message.id),
      referenceDate: message.timestamp.toISOString(),
    });
  }

  private async publishConfirmation(
    cycle: NonNullable<ActiveCycle>,
    message: {
      readonly id: string;
      readonly conversationId: string;
    },
    specification: ProfileQuestionSpecification,
    answer: RecognizedProfileAnswer,
  ): Promise<void> {
    if (answer.value === undefined) return;
    const question = this.questionRealizer.realizeConfirmation(
      specification,
      answer.value,
    );
    await this.publishQuestion({
      userId: cycle.userId,
      conversationId: message.conversationId,
      sourceMessageId: message.id,
      content: question.text,
    });
  }

  private async publishQuestion(input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly sourceMessageId: string;
    readonly content: string;
  }): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const existing = await transaction.outboundMessage.findUnique({
        where: {
          sourceMessageId_responseType: {
            sourceMessageId: input.sourceMessageId,
            responseType: ResponseType.PROFILE_ACQUISITION,
          },
        },
      });
      if (
        existing &&
        (existing.userId !== input.userId ||
          existing.conversationId !== input.conversationId ||
          existing.content !== input.content)
      ) {
        throw new Error(
          'Outbound idempotente de aquisição possui conteúdo divergente',
        );
      }
      const outbound =
        existing ??
        (await transaction.outboundMessage.create({
          data: {
            userId: input.userId,
            conversationId: input.conversationId,
            sourceMessageId: input.sourceMessageId,
            responseType: ResponseType.PROFILE_ACQUISITION,
            content: input.content,
          },
        }));
      // Creation and event publication commit atomically. A committed outbound
      // already owns its dispatch, including retries before askedAt is recorded.
      if (existing) return;
      await this.eventBus.publish(
        {
          eventType: INTERNAL_EVENT.OUTBOUND_MESSAGE_REQUESTED,
          aggregateType: 'OUTBOUND_MESSAGE',
          aggregateId: outbound.id,
          payload: {
            outboundMessageId: outbound.id,
            userId: outbound.userId,
            conversationId: outbound.conversationId,
            sourceMessageId: outbound.sourceMessageId,
            responseType: outbound.responseType,
          },
        },
        transaction,
      );
    });
  }

  private findActiveCycle(userId: string) {
    return this.prisma.coachProfileAcquisitionCycle.findFirst({
      where: { userId, active: true },
      orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
    });
  }

  private async refreshRuntime(
    userId: string,
    referenceDate: Date,
  ): Promise<void> {
    try {
      await this.runtime.evaluate(userId, referenceDate);
    } catch {
      await this.audit(userId, null, {
        event: 'SNAPSHOT_REFRESH_FAILED',
      });
    }
  }

  private async audit(
    userId: string,
    cycleId: string | null,
    metadata: Readonly<Record<string, string | number | null>>,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        userId,
        action: 'PROFILE_ACQUISITION_INTERNAL_ROLLOUT',
        entityType: 'COACH_PROFILE_ACQUISITION_CYCLE',
        entityId: cycleId ?? userId,
        metadata: {
          ...metadata,
          mode: this.config.get().mode,
        },
      },
    });
  }

  private responseMilliseconds(
    cycle: NonNullable<ActiveCycle>,
    message: { readonly timestamp: Date },
  ): number | null {
    return cycle.askedAt
      ? Math.max(0, message.timestamp.getTime() - cycle.askedAt.getTime())
      : null;
  }

  private responseToken(messageId: string): string {
    return createHash('sha256').update(messageId.trim()).digest('hex');
  }

  private operationKey(parts: readonly string[]): string {
    return (
      'profile-acquisition-cycle:' +
      createHash('sha256').update(parts.join(':')).digest('hex')
    );
  }

  private profileIntent(
    intent: 'DIET' | 'WORKOUT' | 'BOTH' | 'UNKNOWN',
  ): ProfileAcquisitionIntent | null {
    switch (intent) {
      case 'DIET':
        return PROFILE_ACQUISITION_INTENT.DIET_PLAN_REQUEST;
      case 'WORKOUT':
        return PROFILE_ACQUISITION_INTENT.WORKOUT_PLAN_REQUEST;
      case 'BOTH':
        return PROFILE_ACQUISITION_INTENT.COMBINED_PLAN_REQUEST;
      default:
        return null;
    }
  }

  private runtimeReason(
    reason:
      | 'NO_ELIGIBLE_FIELD'
      | 'PLANNER_DID_NOT_REQUEST_ACQUISITION'
      | 'QUESTION_MAPPING_UNAVAILABLE'
      | 'READY',
  ): ProfileAcquisitionRolloutReason {
    return reason === 'READY' ? 'QUESTION_PREPARED' : reason;
  }

  private rolloutResult(
    executed: boolean,
    questionCreated: boolean,
    reason: ProfileAcquisitionRolloutReason,
    mode: ProfileAcquisitionMode,
    cycleId: string | null = null,
    field: ProfileAcquisitionRolloutResult['field'] = null,
  ): ProfileAcquisitionRolloutResult {
    return Object.freeze({
      executed,
      questionCreated,
      reason,
      mode,
      cycleId,
      field,
    });
  }

  private captureResult(
    handled: boolean,
    duplicated: boolean,
    persisted: boolean,
    reason: ProfileAcquisitionRolloutReason,
    cycleId: string | null = null,
    field: ProfileAcquisitionCaptureResult['field'] = null,
    continuationMessageId?: string,
    originalRequestMessageId?: string,
    originalIntent?: ProductivePlanningIntent,
  ): ProfileAcquisitionCaptureResult {
    return Object.freeze({
      handled,
      duplicated,
      persisted,
      reason,
      cycleId,
      field,
      continuationMessageId,
      originalRequestMessageId,
      originalIntent,
    });
  }

  private productiveOrigin(intent: ProductivePlanningIntent): string {
    return intent === 'WORKOUT'
      ? WORKOUT_V2_ORIGIN
      : intent === 'DIET'
        ? NUTRITION_V2_ORIGIN
        : COMBINED_V2_ORIGIN;
  }

  private productiveOriginWhere(): {
    origin: { startsWith: string };
  }[] {
    return [
      { origin: { startsWith: `${WORKOUT_V2_ORIGIN}:` } },
      { origin: { startsWith: `${NUTRITION_V2_ORIGIN}:` } },
      { origin: { startsWith: `${COMBINED_V2_ORIGIN}:` } },
    ];
  }

  private isProductiveOrigin(origin: string): boolean {
    return this.productiveIntent(origin) !== undefined;
  }

  private productiveIntent(
    origin: string,
  ): ProductivePlanningIntent | undefined {
    if (origin.startsWith(`${WORKOUT_V2_ORIGIN}:`)) return 'WORKOUT';
    if (origin.startsWith(`${NUTRITION_V2_ORIGIN}:`)) return 'DIET';
    if (origin.startsWith(`${COMBINED_V2_ORIGIN}:`)) return 'BOTH';
    return undefined;
  }

  private productiveOriginalRequest(origin: string): string | undefined {
    const intent = this.productiveIntent(origin);
    if (!intent) return undefined;
    return origin.slice(this.productiveOrigin(intent).length + 1);
  }

  private async cycleBelongsToConversation(
    cycle: NonNullable<ActiveCycle>,
    conversationId: string,
  ): Promise<boolean> {
    if (!cycle.sourceMessageId) return false;
    const source = await this.prisma.message.findFirst({
      where: {
        id: cycle.sourceMessageId,
        conversationId,
        conversation: { userId: cycle.userId },
      },
      select: { id: true },
    });
    return source !== null;
  }

  private async shouldSupersedeActiveCycle(
    cycle: NonNullable<ActiveCycle>,
    outbound: {
      readonly userId: string;
      readonly conversationId: string;
      readonly sourceMessageId: string;
      readonly sentAt: Date;
      readonly replyToExternalMessageId?: string | null;
    },
    origin: string,
  ): Promise<boolean> {
    if (
      cycle.status !== CoachProfileAcquisitionCycleStatus.ASKED ||
      cycle.askedAt === null ||
      cycle.resultCode?.startsWith('PROCESSING:') === true ||
      !this.isProductiveOrigin(cycle.origin) ||
      !this.isProductiveOrigin(origin) ||
      cycle.sourceMessageId === outbound.sourceMessageId ||
      Boolean(outbound.replyToExternalMessageId)
    ) {
      return false;
    }

    const activeOriginalRequest = this.productiveOriginalRequest(cycle.origin);
    const incomingOriginalRequest = this.productiveOriginalRequest(origin);

    if (
      !activeOriginalRequest ||
      !incomingOriginalRequest ||
      activeOriginalRequest === incomingOriginalRequest
    ) {
      return false;
    }

    if (
      !(await this.cycleBelongsToConversation(cycle, outbound.conversationId))
    ) {
      return false;
    }

    const state = await this.responseContextState(cycle, {
      timestamp: outbound.sentAt,
      conversationId: outbound.conversationId,
      replyToExternalMessageId: null,
    });

    // A message that reached this point was already refused as an answer by the
    // capture step, so an unanswered plain question must be asked again instead
    // of leaving the user without a reply. A failed-reprompt cycle stays recoverable.
    return (
      state === 'FENCED' ||
      (state === 'CONTEXTUAL' && !cycle.resultCode?.startsWith('REPROMPT:'))
    );
  }

  private async responseIsContextual(
    cycle: NonNullable<ActiveCycle>,
    message: {
      readonly timestamp: Date;
      readonly conversationId: string;
      readonly replyToExternalMessageId: string | null;
    },
  ): Promise<boolean> {
    return (await this.responseContextState(cycle, message)) === 'CONTEXTUAL';
  }

  private async responseContextState(
    cycle: NonNullable<ActiveCycle>,
    message: {
      readonly timestamp: Date;
      readonly conversationId: string;
      readonly replyToExternalMessageId: string | null;
    },
  ): Promise<ResponseContextState> {
    const confirming =
      cycle.status === CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING;
    const reference = confirming ? cycle.answeredAt : cycle.askedAt;
    if (!reference) return 'NOT_CONTEXTUAL';

    const confirmations = await this.prisma.outboundMessage.findMany({
      where: {
        userId: cycle.userId,
        conversationId: message.conversationId,
        responseType: ResponseType.PROFILE_ACQUISITION,
        status: {
          in: [OutboundMessageStatus.SENT, OutboundMessageStatus.DELIVERED],
        },
        sentAt: { gte: reference, lt: message.timestamp },
      },
      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        externalMessageId: true,
        sentAt: true,
        sourceMessageId: true,
      },
    });

    const reprompt = cycle.resultCode?.startsWith('REPROMPT:')
      ? cycle.resultCode
      : null;

    const confirmation = confirmations.find((candidate) => {
      return confirming
        ? this.confirmationSourceMatches(cycle, candidate.sourceMessageId)
        : reprompt
          ? reprompt ===
            'REPROMPT:' + this.responseToken(candidate.sourceMessageId)
          : candidate.sourceMessageId === cycle.sourceMessageId;
    });

    const failedReprompts =
      !confirmation && reprompt
        ? await this.prisma.outboundMessage.findMany({
            where: {
              userId: cycle.userId,
              conversationId: message.conversationId,
              responseType: ResponseType.PROFILE_ACQUISITION,
              status: OutboundMessageStatus.FAILED,
              createdAt: { gte: reference, lt: message.timestamp },
            },
            select: { sourceMessageId: true },
          })
        : [];

    const failedReprompt = failedReprompts.find(
      (candidate) =>
        reprompt ===
        'REPROMPT:' + this.responseToken(candidate.sourceMessageId),
    );

    const contextualQuestion =
      confirmation ??
      (failedReprompt
        ? confirmations.find(
            (candidate) =>
              candidate.sourceMessageId === cycle.sourceMessageId &&
              candidate.sentAt,
          )
        : null);

    if (!contextualQuestion?.sentAt) return 'NOT_CONTEXTUAL';

    if (message.replyToExternalMessageId) {
      return message.replyToExternalMessageId ===
        contextualQuestion.externalMessageId
        ? 'CONTEXTUAL'
        : 'NOT_CONTEXTUAL';
    }

    const [newerOutbound, newerScheduled] = await Promise.all([
      this.prisma.outboundMessage.findFirst({
        where: {
          userId: cycle.userId,
          conversationId: message.conversationId,
          status: {
            in: [OutboundMessageStatus.SENT, OutboundMessageStatus.DELIVERED],
          },
          sentAt: { gt: contextualQuestion.sentAt, lt: message.timestamp },
        },
        select: { id: true },
      }),
      this.prisma.scheduledMessage.findFirst({
        where: {
          userId: cycle.userId,
          conversationId: message.conversationId,
          status: ScheduledMessageStatus.SENT,
          sentAt: { gt: contextualQuestion.sentAt, lt: message.timestamp },
          NOT: {
            OR: [
              {
                context: {
                  path: ['source'],
                  equals: COACH_PROACTIVE_SOURCE,
                },
              },
              {
                context: {
                  path: ['source'],
                  equals: COACH_RETENTION_SOURCE,
                },
              },
            ],
          },
        },
        select: { id: true },
      }),
    ]);

    return newerOutbound === null && newerScheduled === null
      ? 'CONTEXTUAL'
      : 'FENCED';
  }

  private async findCycleForOutbound(
    outbound: {
      readonly userId: string;
      readonly conversationId: string;
      readonly sourceMessageId: string;
    },
    productiveOnly: boolean,
  ): Promise<ActiveCycle> {
    const token = this.responseToken(outbound.sourceMessageId);
    const processingResultCode = 'PROCESSING:' + token;
    const repromptResultCode = 'REPROMPT:' + token;
    const cycle = await this.prisma.coachProfileAcquisitionCycle.findFirst({
      where: {
        userId: outbound.userId,
        active: true,
        ...(productiveOnly ? { OR: this.productiveOriginWhere() } : {}),
        AND: [
          {
            OR: [
              { sourceMessageId: outbound.sourceMessageId },
              {
                status: CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING,
                resultCode: { endsWith: token },
              },
              {
                status: CoachProfileAcquisitionCycleStatus.ASKED,
                askedAt: { not: null },
                resultCode: { in: [processingResultCode, repromptResultCode] },
              },
            ],
          },
        ],
      },
      orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
    });
    if (!cycle || cycle.userId !== outbound.userId) return null;
    if (
      !(await this.cycleBelongsToConversation(cycle, outbound.conversationId))
    )
      return null;
    return cycle.sourceMessageId === outbound.sourceMessageId ||
      this.confirmationSourceMatches(cycle, outbound.sourceMessageId)
      ? cycle
      : (await this.repromptSourceMatches(cycle, outbound))
        ? cycle
        : null;
  }

  private confirmationSourceMatches(
    cycle: NonNullable<ActiveCycle>,
    sourceMessageId: string,
  ): boolean {
    return (
      cycle.status ===
        CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING &&
      cycle.answeredAt !== null &&
      cycle.resultCode?.endsWith(this.responseToken(sourceMessageId)) === true
    );
  }

  private async repromptSourceMatches(
    cycle: NonNullable<ActiveCycle>,
    outbound: {
      readonly userId: string;
      readonly conversationId: string;
      readonly sourceMessageId: string;
    },
  ): Promise<boolean> {
    if (
      cycle.status !== CoachProfileAcquisitionCycleStatus.ASKED ||
      cycle.askedAt === null
    ) {
      return false;
    }
    const token = this.responseToken(outbound.sourceMessageId);
    if (
      cycle.resultCode !== 'PROCESSING:' + token &&
      cycle.resultCode !== 'REPROMPT:' + token
    ) {
      return false;
    }
    const source = await this.prisma.message.findFirst({
      where: {
        id: outbound.sourceMessageId,
        conversationId: outbound.conversationId,
        conversation: { userId: outbound.userId },
      },
      select: { id: true },
    });
    return source !== null;
  }
}
