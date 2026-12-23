import { ConversationContinuationStore } from './conversation-continuation.store';
import {
  isThirdPartyWorkoutRequest,
  isWorkoutEffectAuthorized,
} from '../../workout/v2/workout-generation-authorization.policy';
import { explicitContinuationDomain } from '../understanding/explicit-continuation-domain.policy';
import { selfContainedNutritionRequest } from '../understanding/nutrition-request.policy';
import {
  effectiveNutritionRequest,
  readOnlyFollowUp,
  referentCompatibility,
} from './conversation-read-only-referent.policy';
import {
  dailyQuery,
  isDailyMealRequest,
} from '../understanding/daily-query.policy';
import { Injectable, Optional } from '@nestjs/common';
import {
  NutritionIntakeLedgerService,
  recordedDescription,
} from '../../nutrition/nutrition-intake-ledger.service';
import {
  foldIntake,
  foodTokens,
  MEAL_LABELS,
  mealFoods,
  mentionedMeal,
} from '../../nutrition/nutrition-intake-correction.policy';
import type { IntakeEvidence } from '../../nutrition/nutrition-intake-evidence.policy';
import { MessageType, ScheduledMessageStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CurrentWorkoutPlanReaderService } from '../../workout/v2/current-workout-plan-reader.service';
import { isWorkoutCurrentPlanRead } from '../../workout/v2/workout-current-plan-read.policy';
import { ConversationCurrentNutritionContextService } from './conversation-current-nutrition-context.service';
import { ConversationContinuationSemanticsService } from './conversation-continuation-semantics.service';
import type { ContinuationInterpretation } from './conversation-continuation-semantics.service';
import { ConversationPublicAnswerBoundaryService } from './conversation-public-answer-boundary.service';
import { ConversationSafetyDetectorService } from '../understanding/conversation-safety-detector.service';
import { ConversationMessageNormalizerService } from '../understanding/conversation-message-normalizer.service';
import { evaluateConversationSafety } from '../routing/conversation-safety-routing.policy';
import { ConversationQAFollowUpContextService } from './conversation-qa-follow-up-context.service';
import { CoachProactiveSchedulePolicy } from '../../automation/coach-proactive-schedule.policy';
import {
  continuation,
  parseContinuation,
  record,
  type PendingContinuation,
  type ContinuationReply,
  type ContinuationMeal,
} from './conversation-continuation.contract';
import {
  datedModalities,
  nothingStarted,
  whichModalityFirst,
  WORKOUT_CHOICE_QUESTION,
} from './conversation-training-intent.policy';
import { hasWorkoutEffectRefusal } from '../understanding/planning-request-polarity.policy';

const DAY_REQUEST: Readonly<Record<string, string>> = {
  TODAY: 'hoje',
  // The canonical reader resolves "ontem" to the previous civil date in the
  // customer's timezone (A3); it is a read, never a completion record.
  YESTERDAY: 'ontem',
  TOMORROW: 'amanhã',
  MONDAY: 'segunda-feira',
  TUESDAY: 'terça-feira',
  WEDNESDAY: 'quarta-feira',
  THURSDAY: 'quinta-feira',
  FRIDAY: 'sexta-feira',
  SATURDAY: 'sábado',
  SUNDAY: 'domingo',
  NEXT: 'qual meu próximo treino',
  WHOLE_PLAN: 'meu treino',
};
const URGENT_GUIDANCE =
  'Interrompa a atividade e procure atendimento médico urgente. Se houver risco imediato, peça ajuda agora.';
const DISCOMFORT_GUIDANCE =
  'Respeite o desconforto e procure orientação profissional antes de continuar. Não force a atividade.';
const SAFE_CONTEXT =
  'Pode me dizer a que mensagem você está respondendo? Ainda não tenho contexto suficiente para confirmar isso.';
/** What the interpreter may see of a record. The provider boundary rejects any
 * payload carrying `*Id` keys, so stored evidence is never forwarded as is. */
function modelIntakeRecord(entry: {
  id: string;
  kind: string;
  occurredAt: Date;
  evidence: unknown;
}) {
  const evidence = record(entry.evidence) ? entry.evidence : {};
  return {
    id: entry.id,
    kind: entry.kind,
    occurredAt: entry.occurredAt.toISOString(),
    evidence: {
      description: recordedDescription(entry.evidence),
      meal: typeof evidence.meal === 'string' ? evidence.meal : null,
      volumeMl:
        typeof evidence.volumeMl === 'number' ? evidence.volumeMl : null,
    },
  };
}

@Injectable()
export class ConversationContinuationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly semantics: ConversationContinuationSemanticsService,
    private readonly workout: CurrentWorkoutPlanReaderService,
    private readonly nutrition: ConversationCurrentNutritionContextService,
    private readonly boundary: ConversationPublicAnswerBoundaryService,
    private readonly safety: ConversationSafetyDetectorService,
    private readonly normalizer: ConversationMessageNormalizerService,
    private readonly qaFollowUp: ConversationQAFollowUpContextService,
    private readonly store: ConversationContinuationStore,
    @Optional() private readonly intakeLedger?: NutritionIntakeLedgerService,
  ) {}
  /** Fixed guidance when the text reports pain or a clinical risk. */
  safetyGuidance(text: string): string | null {
    const safety = evaluateConversationSafety(
      this.safety.detect(this.normalizer.normalize(text)).safety,
    );
    if (!safety.routeRequired) return null;
    return safety.action === 'URGENT_GUIDANCE'
      ? URGENT_GUIDANCE
      : DISCOMFORT_GUIDANCE;
  }
  enabled(userId: string) {
    return this.store.enabled(userId);
  }
  source(userId: string, messageId: string, type: MessageType) {
    return this.store.source(userId, messageId, type);
  }
  pending(
    userId: string,
    message: {
      conversationId: string;
      timestamp: Date;
      replyToExternalMessageId: string | null;
    },
  ) {
    return this.store.pending(userId, message);
  }
  claim(
    transaction: Prisma.TransactionClient,
    userId: string,
    conversationId: string,
    messageId: string,
    reply: ContinuationReply,
    at: Date,
  ) {
    return this.store.claim(
      transaction,
      userId,
      conversationId,
      messageId,
      reply,
      at,
    );
  }
  bindMedia(userId: string, messageId: string) {
    return this.store.bindMedia(userId, messageId);
  }
  releaseMedia(userId: string, messageId: string) {
    return this.store.releaseMedia(userId, messageId);
  }
  completeMedia(
    transaction: Prisma.TransactionClient,
    userId: string,
    conversationId: string,
    messageId: string,
    reply: ContinuationReply,
  ) {
    return this.store.completeMedia(
      transaction,
      userId,
      conversationId,
      messageId,
      reply,
    );
  }
  async resolve(
    userId: string,
    messageId: string,
  ): Promise<ContinuationReply | null> {
    const fallback = this.publicReply({
      content: SAFE_CONTEXT,
      domain: 'GENERAL',
      pending: null,
      next: null,
      outcome: 'UNKNOWN',
      evidence: {},
    });
    const result = await this.store.resolveOnce(
      userId,
      messageId,
      MessageType.TEXT,
      () => this.resolveUncached(userId, messageId),
      fallback,
    );
    // A semantic receipt describes continuity, never overrides the owned turn's
    // authorization. This also fences historical SAFE_CONTEXT receipts on replay.
    if (
      result &&
      !result.evidence.safetyAction &&
      !result.evidence.requestedModalities
    ) {
      const message = await this.source(userId, messageId, MessageType.TEXT);
      if (!message) return null;
      if (isWorkoutEffectAuthorized(message.content)) {
        const effect = result.evidence.workoutEffect;
        const quote = result.evidence.workoutRequestQuote;
        if (
          (effect !== 'GENERATE' && effect !== 'UPDATE') ||
          typeof quote !== 'string' ||
          !isWorkoutEffectAuthorized(message.content, {
            effect,
            requestQuote: quote,
            interpreted: true,
          })
        )
          return null;
      }
    }
    // Durable receipts may predate this policy. They do not authorize a reader
    // whose domain contradicts the owned inbound's independent current intent.
    if (result?.next?.kind === 'WORKOUT_DAY_QUERY') {
      const message = await this.source(userId, messageId, MessageType.TEXT);
      if (!message) return null;
      const domain = explicitContinuationDomain(message.content);
      if (domain && domain !== 'WORKOUT') return null;
    }
    return result ? this.publicReply(result) : null;
  }
  publicText(content: string, structured = false): string {
    const projected = structured
      ? this.boundary.projectStructuredText(content)
      : this.boundary.projectText(content);
    return projected ?? this.boundary.projectText(SAFE_CONTEXT)!;
  }
  private publicReply(reply: ContinuationReply): ContinuationReply {
    const content =
      reply.domain === 'WORKOUT' ||
      (reply.domain === 'NUTRITION' &&
        reply.evidence.responseSource === 'CONVERSATION_RUNTIME' &&
        reply.evidence.publicationKind === 'CANONICAL_NUTRITION_PLAN')
        ? this.boundary.projectStructuredText(reply.content)
        : this.boundary.projectText(reply.content);
    if (!content)
      if (
        reply.evidence.workoutEffect === 'GENERATE' ||
        reply.evidence.workoutEffect === 'UPDATE'
      )
        return { ...reply, content: '' };
    if (!content)
      return {
        content: this.publicText(SAFE_CONTEXT),
        domain: 'GENERAL',
        next: null,
        pending: null,
        outcome: 'UNKNOWN',
        evidence: {},
      };
    return { ...reply, content };
  }
  private async resolveUncached(
    userId: string,
    messageId: string,
  ): Promise<ContinuationReply | null> {
    if (!this.enabled(userId)) return null;
    const message = await this.source(userId, messageId, MessageType.TEXT);
    if (!message) return null;
    const safety = evaluateConversationSafety(
      this.safety.detect(this.normalizer.normalize(message.content)).safety,
    );
    if (safety.routeRequired)
      return {
        content:
          safety.action === 'URGENT_GUIDANCE'
            ? URGENT_GUIDANCE
            : DISCOMFORT_GUIDANCE,
        domain: 'GENERAL',
        pending: null,
        next: null,
        outcome: 'UNKNOWN',
        evidence: { safetyAction: safety.action },
      };
    // Explicit daily reads belong to their canonical reader, not reminder replies.
    if (isDailyMealRequest(message.content) || dailyQuery(message.content))
      return null;
    if (selfContainedNutritionRequest(message.content)) return null;
    const modalities = datedModalities(message.content);
    if (modalities)
      return {
        content: whichModalityFirst(modalities),
        domain: 'WORKOUT',
        pending: null,
        next: continuation('WORKOUT_CHOICE', message.timestamp),
        outcome: 'UNKNOWN',
        evidence: {
          requestedModalities: modalities.map((item) => ({
            modality: item.modality,
            day: item.day,
          })),
        },
      };
    const followUp = readOnlyFollowUp(message.content);
    if (followUp) {
      const lookup = {
        userId,
        conversationId: message.conversationId,
        messageId,
      };
      if (await this.qaFollowUp.hasBlockingLifecycle(lookup, message.timestamp))
        return null;
      if (
        followUp.currentTurn.domain === 'WORKOUT' ||
        followUp.currentTurn.domain === 'COMBINED'
      )
        return null;
      const referent = await this.qaFollowUp.findReferent(lookup);
      if (
        referent &&
        referentCompatibility(followUp.currentTurn, referent) !== 'COMPATIBLE'
      )
        return null;
      if (referent && effectiveNutritionRequest(followUp, referent))
        return {
          content: SAFE_CONTEXT,
          domain: 'GENERAL',
          pending: null,
          next: null,
          outcome: 'UNKNOWN',
          evidence: { delegateRuntime: true },
        };
    }
    const explicitDomain = explicitContinuationDomain(message.content);
    let pending = await this.pending(userId, message);
    if (
      pending &&
      explicitDomain &&
      explicitDomain !== pending.continuation.domain &&
      !message.replyToExternalMessageId
    ) {
      // Workout reads use this service's owned reader, but never the old pending.
      if (
        explicitDomain !== 'WORKOUT' ||
        !isWorkoutCurrentPlanRead(message.content)
      )
        return null;
      pending = null;
    }
    if (pending?.continuation.kind === 'MEAL_CORRECTION_TARGET') {
      const chosen = await this.chosenCorrection(userId, message, pending);
      if (chosen) return chosen;
    }
    const interpreted = this.intakeLedger
      ? await this.semantics.interpret(
          message.content,
          pending,
          this.intakeLedger
            ? (
                await this.intakeLedger.recent(
                  userId,
                  message.conversationId,
                  message.timestamp,
                )
              ).map(modelIntakeRecord)
            : [],
        )
      : await this.semantics.interpret(message.content, pending);
    // A semantic capability is not authorized by the previous topic. Enforce
    // the current domain even for a quoted reminder and an uncertain model.
    if (
      interpreted &&
      explicitDomain &&
      ((interpreted.action === 'WORKOUT_QUERY' &&
        explicitDomain !== 'WORKOUT') ||
        (interpreted.action === 'MEAL_REPLY' && explicitDomain !== 'NUTRITION'))
    )
      return null;
    const safe = (): ContinuationReply => ({
      content: SAFE_CONTEXT,
      domain: 'GENERAL',
      next: null,
      pending: null,
      outcome: 'UNKNOWN',
      evidence: {},
    });
    // Preserve legitimate mixed reminder/effect interpretations, but an uncertain
    // or read-only interpretation cannot consume an explicit planning request.
    if (
      isWorkoutEffectAuthorized(message.content) &&
      (!interpreted?.workoutEffect || interpreted.workoutEffect === 'NONE')
    )
      return null;
    // A canonical turn never re-enters the proactive regex classifier on uncertainty.
    if (
      !message.replyToExternalMessageId &&
      interpreted?.action !== 'WORKOUT_QUERY'
    ) {
      const profile = await this.prisma.coachProfileAcquisitionCycle.findFirst({
        where: {
          userId,
          active: true,
          askedAt: { not: null },
          expiresAt: { gt: message.timestamp },
          status: { in: ['ASKED', 'CONFIRMATION_PENDING'] },
        },
        select: { id: true },
      });
      if (profile) return null;
    }
    if (
      !pending &&
      (!interpreted || interpreted.action === 'UNRESOLVED') &&
      (await this.qaFollowUp.findPending({
        userId,
        conversationId: message.conversationId,
        messageId,
      }))
    )
      return { ...safe(), evidence: { delegateRuntime: true } };
    if (!interpreted) return safe();
    if (interpreted.intakeClarification)
      return {
        content:
          'Você trouxe mais de um registro. Ainda não registrei essas informações; me envie a refeição e cada volume de água separadamente para eu acompanhar sem perder nada.',
        domain: interpreted.action === 'MEAL_REPLY' ? 'NUTRITION' : 'HYDRATION',
        pending: null,
        next: null,
        outcome: 'COMPLETED',
        evidence: { intakeClarification: true },
      };
    if (
      interpreted.intake?.kind === 'MEAL' &&
      interpreted.intake.action === 'CORRECT'
    )
      return this.mealCorrection(userId, message, interpreted.intake, pending);
    if (
      interpreted.intake &&
      (interpreted.consumption === 'CONFIRMED' ||
        interpreted.intake.action === 'DELETE' ||
        interpreted.intake.action === 'CORRECT' ||
        interpreted.intake.kind === 'WATER_GOAL') &&
      (!interpreted.workoutEffect || interpreted.workoutEffect === 'NONE')
    ) {
      if (
        interpreted.intake.action === 'DELETE' ||
        interpreted.intake.action === 'CORRECT'
      )
        return {
          content:
            interpreted.intake.action === 'DELETE'
              ? 'Retirei esse registro do acompanhamento. O histórico da correção fica preservado.'
              : 'Atualizei esse registro com o que você informou. Não contei como uma nova refeição ou um novo volume.',
          domain:
            interpreted.action === 'MEAL_REPLY' ? 'NUTRITION' : 'HYDRATION',
          pending: null,
          next: null,
          outcome: 'COMPLETED',
          evidence: { intake: { ...interpreted.intake } },
        };
      if (
        interpreted.action === 'HYDRATION_REPLY' &&
        interpreted.intake.kind !== 'MEAL'
      ) {
        return {
          content:
            'Obrigado por contar. Continue distribuindo a água aos poucos ao longo do dia, sem tentar compensar tudo de uma vez.',
          domain: 'HYDRATION',
          pending:
            pending?.continuation.domain === 'HYDRATION' &&
            interpreted.intake.kind !== 'WATER_GOAL'
              ? pending
              : null,
          next: null,
          outcome: 'COMPLETED',
          evidence: {
            consumption:
              interpreted.intake.kind === 'WATER_GOAL'
                ? 'UNKNOWN'
                : 'CONFIRMED',
            hydrationGoal: false,
            intake: { ...interpreted.intake },
          },
        };
      }
      if (
        interpreted.action === 'MEAL_REPLY' &&
        interpreted.intake.kind === 'MEAL'
      ) {
        const mealPending =
          pending?.continuation.domain === 'NUTRITION' &&
          interpreted.intake.day !== 'YESTERDAY' &&
          (pending.continuation.meal === interpreted.meal ||
            (interpreted.reference === 'PENDING' &&
              interpreted.meal === 'UNKNOWN'))
            ? pending
            : null;
        const response = await this.mealReply(
          userId,
          interpreted.intake.quote,
          interpreted.meal,
          interpreted.intake.day === 'YESTERDAY'
            ? new Date(
                new CoachProactiveSchedulePolicy()
                  .localDayRange(
                    message.timestamp,
                    message.conversation.user?.preferences?.timezone,
                  )
                  .start.getTime() - 1,
              )
            : message.timestamp,
          mealPending,
          false,
          message.conversation.user?.preferences?.timezone,
          'CONFIRMED',
          interpreted.intake.day === 'YESTERDAY',
        );
        return {
          ...response,
          evidence: {
            ...response.evidence,
            intake: {
              ...interpreted.intake,
              ...(mealPending?.receiptMessageId
                ? { linkedMessageId: mealPending.receiptMessageId }
                : {}),
            },
          },
        };
      }
    }
    if (interpreted.workoutEffect && interpreted.workoutEffect !== 'NONE') {
      return {
        ...safe(),
        content: interpreted.response ?? '',
        pending:
          (interpreted.action === 'HYDRATION_REPLY' &&
            pending?.continuation.domain === 'HYDRATION') ||
          (interpreted.action === 'WORKOUT_REPLY' &&
            pending?.continuation.domain === 'WORKOUT')
            ? pending
            : null,
        outcome:
          interpreted.consumption === 'CONFIRMED' ? 'COMPLETED' : 'UNKNOWN',
        evidence: {
          workoutEffect: interpreted.workoutEffect,
          workoutRequestQuote: interpreted.workoutRequestQuote ?? null,
          consumption: interpreted.consumption,
        },
      };
    }
    // Training intent without saying whether to read or create: the structured
    // decision is "not yet", so ask instead of publishing the model's prose.
    if (
      interpreted.action === 'WORKOUT_REPLY' &&
      interpreted.workoutEffect === 'NONE' &&
      interpreted.reference !== 'PENDING' &&
      !pending &&
      (interpreted.consumption === 'PLANNED' ||
        interpreted.consumption === 'NOT_YET')
    ) {
      const declined = hasWorkoutEffectRefusal(message.content);
      const other = isThirdPartyWorkoutRequest(message.content);
      return {
        content:
          declined || other
            ? nothingStarted(message.content)
            : WORKOUT_CHOICE_QUESTION,
        domain: 'WORKOUT',
        pending: null,
        next:
          declined || other
            ? null
            : continuation('WORKOUT_CHOICE', message.timestamp),
        outcome: 'UNKNOWN',
        evidence: { workoutEffect: 'NONE' },
      };
    }
    // The interpreter resolves the reminder/event; public guidance belongs to QA
    // with the owned profile. No volume ledger is written by this read-only path.
    if (
      interpreted.action === 'HYDRATION_REPLY' &&
      (!interpreted.workoutEffect || interpreted.workoutEffect === 'NONE') &&
      pending?.continuation.domain === 'HYDRATION'
    ) {
      return {
        ...safe(),
        domain: 'HYDRATION',
        pending,
        outcome:
          interpreted.consumption === 'CONFIRMED' ? 'COMPLETED' : 'UNKNOWN',
        evidence: {
          delegateRuntime: true,
          workoutEffect: 'NONE',
          consumption: interpreted.consumption,
          hydrationGoal: false,
        },
      };
    }
    // Interpretation selects a capability; it cannot answer independent guidance
    // with only text/pending. Keep genuinely referential reminder replies below.
    if (
      interpreted.workoutEffect === 'NONE' &&
      (interpreted.action === 'INDEPENDENT' ||
        ((interpreted.reference !== 'PENDING' || !pending) &&
          this.normalizer.normalize(message.content).question &&
          (interpreted.action === 'HYDRATION_REPLY' ||
            interpreted.action === 'WORKOUT_REPLY')))
    )
      return {
        ...safe(),
        evidence: { delegateRuntime: true, workoutEffect: 'NONE' },
      };
    if (
      interpreted.workoutEffect === 'NONE' &&
      (interpreted.action === 'HYDRATION_REPLY' ||
        (interpreted.action === 'WORKOUT_REPLY' && interpreted.response))
    ) {
      const domain = pending?.continuation.domain ?? 'GENERAL';
      return {
        // A standalone hydration report is not a pending answer and the
        // interpreter's prose is not contextual guidance or a tracking receipt.
        content:
          interpreted.action === 'HYDRATION_REPLY'
            ? 'Obrigado por contar. Continue distribuindo a água aos poucos ao longo do dia, sem tentar compensar tudo de uma vez.'
            : (interpreted.response ?? SAFE_CONTEXT),
        domain: interpreted.action === 'HYDRATION_REPLY' ? 'HYDRATION' : domain,
        // A water report cannot resolve a pending meal/workout question.
        pending: interpreted.action === 'HYDRATION_REPLY' ? null : pending,
        next: null,
        outcome:
          interpreted.consumption === 'CONFIRMED' ? 'COMPLETED' : 'UNKNOWN',
        evidence: {
          workoutEffect: 'NONE',
          consumption: interpreted.consumption,
          hydrationGoal: false,
        },
      };
    }
    if (interpreted.action === 'DECLINE')
      return {
        ...safe(),
        content: 'Tudo bem, podemos deixar esse assunto de lado.',
        pending,
        evidence: { declined: true },
      };
    if (interpreted.action === 'INDEPENDENT')
      return interpreted.workoutEffect === 'NONE'
        ? {
            ...safe(),
            evidence: { delegateRuntime: true, workoutEffect: 'NONE' },
          }
        : isWorkoutCurrentPlanRead(message.content)
          ? safe()
          : null;
    if (interpreted.action === 'UNRESOLVED') return safe();
    if (
      interpreted.reference === 'UNRESOLVED' ||
      (interpreted.reference === 'PENDING' && !pending)
    )
      return safe();
    if (interpreted.action === 'WORKOUT_QUERY') {
      if (
        interpreted.reference === 'PENDING' &&
        pending?.continuation.kind !== 'WORKOUT_DAY_QUERY' &&
        pending?.continuation.kind !== 'WORKOUT_CHOICE'
      )
        return safe();
      const request = DAY_REQUEST[interpreted.day];
      if (!request) return safe();
      const presentation = await this.workout.presentCanonicalDay(
        userId,
        request,
        message.timestamp,
        interpreted.day === 'NEXT' && interpreted.reference === 'PENDING'
          ? pending?.continuation.resolvedLocalDate
          : undefined,
      );
      return {
        content: presentation.content,
        domain: 'WORKOUT',
        next: continuation(
          'WORKOUT_DAY_QUERY',
          message.timestamp,
          'UNKNOWN',
          'USER_QUERY',
          presentation.resolvedLocalDate,
        ),
        pending:
          pending?.continuation.kind === 'WORKOUT_DAY_QUERY' ? pending : null,
        outcome: 'UNKNOWN',
        evidence: { day: interpreted.day },
      };
    }
    const domain =
      interpreted.action === 'WORKOUT_REPLY'
        ? 'WORKOUT'
        : interpreted.action === 'HYDRATION_REPLY'
          ? 'HYDRATION'
          : 'NUTRITION';
    if (
      !pending &&
      interpreted.reference === 'EXPLICIT' &&
      domain === 'NUTRITION' &&
      interpreted.description
    )
      return this.mealReply(
        userId,
        interpreted.description,
        interpreted.meal,
        message.timestamp,
        null,
        false,
        message.conversation.user?.preferences?.timezone,
        interpreted.consumption,
      );
    if (
      (!pending &&
        !(
          domain === 'WORKOUT' &&
          interpreted.reference === 'EXPLICIT' &&
          interpreted.consumption === 'CONFIRMED'
        )) ||
      (pending && pending.continuation.domain !== domain)
    )
      return safe();
    if (pending?.continuation.kind === 'WORKOUT_FEEDBACK')
      return { ...safe(), pending, evidence: { delegateRuntime: true } };
    if (
      domain === 'WORKOUT' &&
      pending &&
      pending.continuation.kind !== 'WORKOUT_COMPLETION_CHECK'
    )
      return safe();
    const meal =
      !pending || pending.continuation.meal === 'UNKNOWN'
        ? interpreted.meal
        : pending.continuation.meal;
    if (domain === 'NUTRITION') {
      if (interpreted.description)
        return this.mealReply(
          userId,
          [pending?.reportedContent, interpreted.description]
            .filter(Boolean)
            .join('; '),
          meal,
          message.timestamp,
          pending,
          pending?.reportedContentEstimated === true,
          message.conversation.user?.preferences?.timezone,
          interpreted.consumption,
        );
      const content =
        interpreted.consumption === 'NOT_YET'
          ? 'Tudo bem. Quando fizer a refeição, me conte o que comeu.'
          : interpreted.consumption === 'PLANNED'
            ? 'Combinado. Quando comer, me conte o que teve na refeição.'
            : `O que você comeu${meal === 'LUNCH' ? ' no almoço' : meal === 'DINNER' ? ' no jantar' : ''}?`;
      return {
        content,
        domain,
        next: continuation('MEAL_CONTENT_REQUEST', message.timestamp, meal),
        pending,
        outcome:
          interpreted.consumption === 'CONFIRMED' ? 'COMPLETED' : 'UNKNOWN',
        evidence: {
          consumption: interpreted.consumption,
          contentKnown: false,
          adherence: 'INSUFFICIENT_INFORMATION',
        },
      };
    }
    const outcome =
      interpreted.consumption === 'CONFIRMED'
        ? 'COMPLETED'
        : interpreted.consumption === 'NOT_YET'
          ? 'SKIPPED'
          : interpreted.consumption === 'PLANNED'
            ? 'DEFERRED'
            : 'UNKNOWN';
    const content =
      domain === 'HYDRATION'
        ? interpreted.hydrationGoal && outcome === 'COMPLETED'
          ? 'Boa! Você confirmou sua meta de hidratação. Continue distribuindo a água ao longo do dia 💧'
          : outcome === 'COMPLETED'
            ? 'Boa! Continue bebendo água aos poucos ao longo do dia 💧'
            : 'Quando puder, retome a hidratação aos poucos, sem tentar compensar tudo de uma vez.'
        : outcome === 'COMPLETED'
          ? 'Boa! Como ficou sua energia depois do treino?'
          : outcome === 'DEFERRED'
            ? 'Combinado. Quando terminar o treino, me conte como foi.'
            : outcome === 'SKIPPED'
              ? 'Tudo bem. Retome quando couber na sua rotina, sem tentar compensar.'
              : 'Como ficou seu treino?';
    return {
      content,
      domain,
      pending,
      next:
        domain === 'WORKOUT'
          ? continuation(
              outcome === 'COMPLETED'
                ? 'WORKOUT_FEEDBACK'
                : 'WORKOUT_COMPLETION_CHECK',
              message.timestamp,
            )
          : null,
      outcome,
      evidence: {
        consumption: interpreted.consumption,
        hydrationGoal:
          domain === 'HYDRATION' &&
          interpreted.hydrationGoal &&
          outcome === 'COMPLETED',
      },
    };
  }
  private async activeMeals(
    userId: string,
    message: { conversationId: string; timestamp: Date },
  ) {
    const records = this.intakeLedger
      ? await this.intakeLedger.recent(
          userId,
          message.conversationId,
          message.timestamp,
        )
      : [];
    return records.filter((entry) => entry.kind === 'MEAL');
  }

  private mealOf(evidence: unknown): keyof typeof MEAL_LABELS {
    return record(evidence) && String(evidence.meal) in MEAL_LABELS
      ? (evidence.meal as keyof typeof MEAL_LABELS)
      : 'UNKNOWN';
  }

  /** The reply describes exactly what the write will save, or asks first. */
  private async mealCorrection(
    userId: string,
    message: {
      id: string;
      content: string;
      conversationId: string;
      timestamp: Date;
      replyToExternalMessageId: string | null;
    },
    intake: IntakeEvidence,
    pending: PendingContinuation | null,
  ): Promise<ContinuationReply> {
    const meals = await this.activeMeals(userId, message);
    let target = meals.find((entry) => entry.id === intake.targetRecordId);
    const unchanged = (content: string): ContinuationReply => ({
      content,
      domain: 'NUTRITION',
      pending: null,
      next: null,
      outcome: 'UNKNOWN',
      evidence: {},
    });
    if (!target)
      return unchanged(
        'Não encontrei o registro que você quer corrigir, então não alterei nada. Qual refeição é?',
      );
    // Every recorded meal the words could refer to, on the same day.
    const referents = (intake.changes ?? []).flatMap((change) =>
      foodTokens(change.targetQuote ?? ''),
    );
    const day = target.occurredAt.toISOString().slice(0, 10);
    let candidates = referents.length
      ? meals.filter(
          (entry) =>
            entry.occurredAt.toISOString().slice(0, 10) === day &&
            foodTokens(recordedDescription(entry.evidence)).some((token) =>
              referents.includes(token),
            ),
        )
      : [target];
    const named = mentionedMeal(message.content);
    if (named) {
      const labelled = meals.filter(
        (entry) => this.mealOf(entry.evidence) === named,
      );
      if (labelled.length === 1) {
        target = labelled[0];
        candidates = [target];
      }
    }
    if (candidates.length > 1 && !message.replyToExternalMessageId) {
      const options = candidates.map(
        (entry) =>
          `${MEAL_LABELS[this.mealOf(entry.evidence)]} (${mealFoods(recordedDescription(entry.evidence))})`,
      );
      return {
        content: `Qual refeição devo corrigir: ${options.join(' ou ')}? Ainda não alterei nada.`,
        domain: 'NUTRITION',
        pending,
        next: continuation('MEAL_CORRECTION_TARGET', message.timestamp),
        outcome: 'UNKNOWN',
        evidence: {
          pendingCorrection: {
            originMessageId: message.id,
            intake: JSON.parse(JSON.stringify(intake)),
            candidates: candidates.map((entry) => entry.id),
          },
        },
      };
    }
    return this.appliedCorrection(target, { ...intake }, unchanged);
  }

  private appliedCorrection(
    target: { id: string; evidence: unknown },
    intake: IntakeEvidence & { originMessageId?: string },
    unchanged: (content: string) => ContinuationReply,
  ): ContinuationReply {
    let merged: {
      description: string;
      meal?: string | null;
      unchanged?: boolean;
    } | null;
    try {
      merged = this.intakeLedger!.mergeMeal(target.evidence, intake);
    } catch {
      merged = null;
    }
    if (!merged || merged.unchanged) {
      return unchanged(
        `Não alterei o registro. O que exatamente devo mudar em "${mealFoods(recordedDescription(target.evidence))}"?`,
      );
    }
    const label = MEAL_LABELS[this.mealOf({ meal: merged.meal })];
    return {
      content: `Atualizei o registro (${label}): ${mealFoods(merged.description)}. Não contei como outra refeição.`,
      domain: 'NUTRITION',
      pending: null,
      next: null,
      outcome: 'COMPLETED',
      evidence: {
        intake: JSON.parse(
          JSON.stringify({ ...intake, targetRecordId: target.id }),
        ),
      },
    };
  }

  private async chosenCorrection(
    userId: string,
    message: {
      id: string;
      content: string;
      conversationId: string;
      timestamp: Date;
    },
    pending: PendingContinuation,
  ): Promise<ContinuationReply | null> {
    const waiting = pending.pendingCorrection;
    if (!waiting || !record(waiting.intake)) return null;
    const ids = Array.isArray(waiting.candidates) ? waiting.candidates : [];
    const candidates = (await this.activeMeals(userId, message))
      .filter((entry) => ids.includes(entry.id))
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    const named = mentionedMeal(message.content);
    const folded = foldIntake(message.content);
    const ordinal = /\bprimeir[ao]\b/u.test(folded)
      ? 0
      : /\bsegund[ao]\b/u.test(folded)
        ? 1
        : null;
    const matches = named
      ? candidates.filter((entry) => this.mealOf(entry.evidence) === named)
      : ordinal !== null && candidates[ordinal]
        ? [candidates[ordinal]]
        : [];
    if (matches.length !== 1) return null;
    const reply = this.appliedCorrection(
      matches[0],
      {
        ...(waiting.intake as unknown as IntakeEvidence),
        targetRecordId: matches[0].id,
        originMessageId: String(waiting.originMessageId),
      },
      (content) => ({
        content,
        domain: 'NUTRITION',
        pending,
        next: null,
        outcome: 'UNKNOWN',
        evidence: {},
      }),
    );
    return { ...reply, pending };
  }

  private async mealReply(
    userId: string,
    description: string,
    meal: ContinuationMeal,
    at: Date,
    pending: PendingContinuation | null,
    estimated: boolean,
    timezoneValue?: string | null,
    consumption: ContinuationInterpretation['consumption'] = 'UNKNOWN',
    historical = false,
  ): Promise<ContinuationReply> {
    if (!estimated && consumption !== 'CONFIRMED')
      return {
        content:
          consumption === 'PLANNED'
            ? 'Entendi o que você pretende comer. Quando fizer a refeição, me conte como foi.'
            : 'Esses são os alimentos que você já comeu ou está pensando em comer?',
        domain: 'NUTRITION',
        pending,
        next: continuation('MEAL_CONTENT_REQUEST', at, meal),
        outcome: consumption === 'PLANNED' ? 'DEFERRED' : 'UNKNOWN',
        evidence: {
          consumption,
          contentKnown: true,
          estimated,
          adherence: 'INSUFFICIENT_INFORMATION',
          reportedContent: description,
        },
      };
    const current = historical
      ? await this.nutrition.read(userId, at)
      : await this.nutrition.read(userId);
    const clock = new CoachProactiveSchedulePolicy();
    const timezone = clock.timezone(timezoneValue);
    const local = clock.parts(at, timezone);
    const result =
      current.status === 'AVAILABLE'
        ? await this.semantics.evaluate(
            description,
            meal,
            {
              localDate: { ...local },
              weekday: new Intl.DateTimeFormat('pt-BR', {
                weekday: 'long',
                timeZone: timezone,
              }).format(at),
              days: current.plan.days.map((day) => ({
                label: day.label ?? null,
                meals: day.meals.map((m) => ({
                  name: m.name,
                  time: m.time ?? null,
                  items: m.items.map((item) => ({ ...item })),
                })),
              })),
              substitutions: current.plan.substitutions.map((s) => ({ ...s })),
            },
            estimated,
          )
        : null;
    const content =
      result?.content ??
      (current.status === 'AVAILABLE'
        ? 'Recebi seu relato, mas não consegui comparar a refeição com o plano agora. Não precisa reenviar os alimentos ou as quantidades.'
        : 'Não encontrei um plano alimentar ativo disponível para comparar essa refeição. Não vou presumir o que ele contém.');
    const adherence = result?.adherence ?? 'INSUFFICIENT_INFORMATION';
    return {
      content: this.boundary.projectText(content) ?? SAFE_CONTEXT,
      domain: 'NUTRITION',
      pending,
      next:
        current.status === 'AVAILABLE' &&
        result?.report?.status === 'MISSING_QUANTITIES'
          ? continuation('MEAL_CONTENT_REQUEST', at, meal)
          : null,
      outcome: consumption === 'CONFIRMED' ? 'COMPLETED' : 'UNKNOWN',
      evidence: {
        consumption,
        contentKnown: true,
        estimated,
        adherence,
        mealReportStatus: result?.report?.status ?? 'UNKNOWN',
        mealComparisonStatus:
          result?.comparison ??
          (current.status === 'AVAILABLE'
            ? 'TECHNICAL_FAILURE'
            : 'PLAN_UNAVAILABLE'),
        missingQuantityFoods: result?.report?.missingQuantityFoods
          ? [...result.report.missingQuantityFoods]
          : [],
        reportedContent: description,
      },
    };
  }
  async mediaReply(
    userId: string,
    messageId: string,
    description: string,
  ): Promise<ContinuationReply | null> {
    const fallback = this.publicReply({
      content:
        'Não consegui comparar essa imagem com segurança. Pode me contar o que teve na refeição?',
      domain: 'NUTRITION',
      next: null,
      pending: null,
      outcome: 'UNKNOWN',
      evidence: { estimated: true, consumption: 'UNKNOWN' },
    });
    const result = await this.store.resolveOnce(
      userId,
      messageId,
      MessageType.IMAGE,
      () => this.mediaReplyUncached(userId, messageId, description),
      fallback,
    );
    return result ? this.publicReply(result) : null;
  }
  private async mediaReplyUncached(
    userId: string,
    messageId: string,
    description: string,
  ): Promise<ContinuationReply | null> {
    if (!this.enabled(userId)) return null;
    const message = await this.source(userId, messageId, MessageType.IMAGE);
    if (!message) return null;
    const source = await this.prisma.scheduledMessage.findFirst({
      where: {
        userId,
        conversationId: message.conversationId,
        responseMessageId: messageId,
        status: ScheduledMessageStatus.SENT,
      },
      select: {
        id: true,
        userId: true,
        conversationId: true,
        context: true,
        content: true,
      },
    });
    if (
      !source ||
      source.userId !== userId ||
      source.conversationId !== message.conversationId ||
      !record(source.context)
    )
      return null;
    if (
      (source.context.mediaReceiptState !== 'BOUND' &&
        source.context.mediaReceiptState !== 'COMPLETE') ||
      source.context.mediaReceiptMessageId !== messageId
    )
      return null;
    const parsed = parseContinuation(
      source.context.mediaContinuation,
      message.timestamp,
    );
    if (!parsed || parsed.domain !== 'NUTRITION') return null;
    const cached = source.context.mediaReply;
    if (
      record(cached) &&
      typeof cached.content === 'string' &&
      record(cached.evidence)
    ) {
      const content = this.boundary.projectText(cached.content);
      if (content)
        return {
          content,
          domain: 'NUTRITION',
          next: parseContinuation(cached.next, message.timestamp),
          pending: {
            scheduledMessageId: source.id,
            question: source.content,
            continuation: parsed,
          },
          outcome: 'UNKNOWN',
          evidence: cached.evidence as Prisma.InputJsonObject,
        };
    }
    return this.mealReply(
      userId,
      description,
      parsed.meal,
      message.timestamp,
      {
        scheduledMessageId: source.id,
        question: source.content,
        continuation: parsed,
      },
      true,
      message.conversation.user?.preferences?.timezone,
    );
  }
}
