import { datedWorkoutSessions } from '../workout/v2/dated-workout-sessions';
import { WorkoutPostGenerationValidationError } from '../workout/v2/workout-planning-engine-v2.service';
import { WorkoutDraftCompilationError } from '../workout/v2/workout-v14.compiler';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { isWorkoutMutationRequest } from './workout-mutation-request.policy';
import { describePlanningFailure, redactedStack } from './planning-failure-log';
import { MissingWorkoutProfileDetail, recoverWorkoutFitnessProfile } from '../workout/v2/recover-workout-fitness-profile';
import {
  canGenerateWorkout,
  isWorkoutEffectAuthorized,
  type WorkoutEffectAuthorization,
} from '../workout/v2/workout-generation-authorization.policy';
import { hasWorkoutEffectRefusal } from '../conversation/understanding/planning-request-polarity.policy';
import { productiveWorkoutProfileFacts } from '../context/profile-acquisition/productive-profile-facts';
import {
  CoachProfileAcquisitionField,
  CoachProfileValueSource,
  CoachProfileValueStatus,
  type NutritionArtifactType,
} from '@prisma/client';
import { interpretedWorkoutAuthorization } from '../conversation/runtime/continuation-semantic-receipt';
import { scheduleWorkoutGenerationAck } from './workout-generation-acknowledgement';
import { runningPlanningGate } from './running-planning-gate.policy';
import {
  currentWorkoutModality,
  type WorkoutModalityResolution,
} from '../workout/v2/workout-modality-resolution.service';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { ConversationMessageNormalizerService } from '../conversation/understanding/conversation-message-normalizer.service';
import { ConversationSafetyDetectorService } from '../conversation/understanding/conversation-safety-detector.service';
import { evaluateConversationSafety } from '../conversation/routing/conversation-safety-routing.policy';
import type {
  CoachAdaptiveProfileCollectorInput,
  ProfileAcquisitionContextValue,
  ProfileAcquisitionConversationContext,
  ProfileAcquisitionDecision,
} from '../context/coach-adaptive-profile-collector.contract';
import { profileAcquisitionModalityFromWorkoutModality } from '../context/coach-adaptive-profile-collector.contract';
import { CoachAdaptiveProfileCollectorService } from '../context/coach-adaptive-profile-collector.service';
import { CoachProfileSnapshotBuilder } from '../context/coach-profile-snapshot.builder';
import { CoachConversationHumanContextBuilder } from '../context/coach-conversation-human-context.builder';
import type { CoachProfileSnapshot } from '../context/coach-profile-snapshot.contract';
import type {
  ConversationGoalDecision,
  ConversationGoalPlannerInput,
} from '../context/conversation-goal-planner.contract';
import {
  CONVERSATION_GOAL,
  CONVERSATION_RECOGNIZED_INTENT,
} from '../context/conversation-goal-planner.contract';
import { ConversationGoalPlannerService } from '../context/conversation-goal-planner.service';
import { ConversationNutritionMutationService } from '../conversation/runtime/conversation-nutrition-mutation.service';
import {
  GenerateNutritionPlanV2InputBuilder,
  type GenerateNutritionPlanV2InputSource,
} from '../diet/v2/generate-nutrition-plan-v2-input.builder';
import type { GenerateNutritionPlanV2Input } from '../diet/v2/nutrition-planning-generation.contract';
import { NutritionShadowRuntimeOrchestratorService } from '../diet/v2/shadow-runtime/nutrition-shadow-runtime-orchestrator.service';
import { NutritionKnowledgeResolverService } from '../nutrition-knowledge/nutrition-knowledge-resolver.service';
import { NutritionReasoningEngineService } from '../nutrition-reasoning/nutrition-reasoning-engine.service';
import type { NutritionReasoningResult } from '../nutrition-reasoning/nutrition-reasoning.contract';
import { WorkoutKnowledgeResolverService } from '../workout-knowledge/workout-knowledge-resolver.service';
import { WorkoutReasoningEngineService } from '../workout-reasoning/workout-reasoning-engine.service';
import type { WorkoutReasoningResult } from '../workout-reasoning/workout-reasoning.contract';
import {
  WORKOUT_ARTIFACT_TYPE,
  WORKOUT_MODALITY,
  type WorkoutModality,
} from '../workout/v2/workout-planning-artifact.contract';
import {
  GenerateWorkoutPlanV2InputBuilder,
  WorkoutModalityQuestion,
} from '../workout/v2/generate-workout-plan-v2-input.builder';
import type {
  WorkoutPlanningValue,
  WorkoutRecognizedContext,
} from '../workout/v2/workout-planning-context.contract';
import type { GenerateWorkoutPlanV2Input } from '../workout/v2/workout-planning-generation.contract';
import {
  WorkoutPlanMutationResolverService,
  type WorkoutPlanMutationResolution,
} from '../workout/v2/workout-plan-mutation-resolver.service';
import { PrismaService } from '../prisma/prisma.service';
import type { CoachCommandIntent } from './coach-command.service';
import type { LegacyCoachIntentAdaptation } from './legacy-coach-intent-adapter.contract';
import { LegacyCoachIntentAdapter } from './legacy-coach-intent.adapter';
import { CoachPlanningExecutionDispatcherService } from './coach-planning-execution-dispatcher.service';
import type {
  CoachPlanningDispatchResult,
  CoachPlanningExecutionResult,
  CoachPlanningReasoningState,
} from './coach-planning-execution.contract';
import { NutritionV2PilotService } from './nutrition-v2-pilot.service';
import {
  PlanningExecutionRoutePolicyService,
  type PlanningExecutionRouteSelection,
} from './planning-execution-route-policy.service';
import {
  type CurrentGoalResolution,
  UserGoalEngineService,
} from './user-goal-engine.service';
import {
  CurrentGoalCommitService,
  CurrentGoalPersistenceError,
  type CurrentGoalCommitResult,
} from './current-goal-commit.service';
import type { PendingGoalConfirmationContext } from './pending-conversation-action.contract';
import type { PendingGoalConsumptionResult } from './pending-conversation-action.contract';
import { PendingConversationActionService } from './pending-conversation-action.service';
import { isNutritionCurrentPlanRead } from '../diet/nutrition-current-plan-read.policy';
import { UsageLimitExceededException } from '../entitlements/usage-limit.exception';
import { isWorkoutCurrentPlanRead } from '../workout/v2/workout-current-plan-read.policy';
import { DurableTextPendingError } from '../ai/durable-text-operation.contract';

export interface CoachPlanningRuntimeContext {
  readonly planningDecision?: ConversationGoalDecision;
  readonly originalRequestMessageId?: string;
  readonly conversationId: string;
  readonly messageId: string;
  readonly correlationId: string;
  readonly traceId?: string;
  readonly referenceDate: Date;
  readonly profileId?: string;
  readonly currentMessage?: string;
  readonly workoutEffectAuthorization?: WorkoutEffectAuthorization;
  readonly pendingGoalConfirmation?: PendingGoalConfirmationContext;
  readonly suppressCurrentGoalResolution?: boolean;
}

interface PreparedV2PlanningContext {
  readonly decision: ConversationGoalDecision;
  readonly snapshot: CoachProfileSnapshot;
  readonly source: GenerateNutritionPlanV2InputSource;
  readonly generationInput: GenerateNutritionPlanV2Input | null;
  readonly expectedArtifactType: NutritionArtifactType | null;
  readonly goalResolution: CurrentGoalResolution | undefined;
  readonly workoutGenerationInput: GenerateWorkoutPlanV2Input | null;
  readonly workoutProfileId: string | null;
  readonly workoutMutation: boolean;
  readonly workoutMutationReady: boolean;
  readonly workoutV2Response: string | null;
  readonly profileAcquisitionContext: ProfileAcquisitionConversationContext;
}

export class PendingGoalContinuationInProgressError extends Error {
  constructor() {
    super('PENDING_GOAL_CONTINUATION_IN_PROGRESS');
    this.name = PendingGoalContinuationInProgressError.name;
  }
}

@Injectable()
export class CoachPlanningExecutionService {
  private readonly logger = new Logger(CoachPlanningExecutionService.name);

  constructor(
    private readonly dispatcher: CoachPlanningExecutionDispatcherService,
    private readonly snapshotBuilder?: CoachProfileSnapshotBuilder,
    private readonly intentAdapter?: LegacyCoachIntentAdapter,
    private readonly collector?: CoachAdaptiveProfileCollectorService,
    private readonly planner?: ConversationGoalPlannerService,
    private readonly nutritionPlanningInputBuilder?: GenerateNutritionPlanV2InputBuilder,
    private readonly nutritionShadowRuntime?: NutritionShadowRuntimeOrchestratorService,
    _nutritionV2Pilot?: NutritionV2PilotService,
    private readonly nutritionKnowledge?: NutritionKnowledgeResolverService,
    private readonly nutritionReasoningEngine?: NutritionReasoningEngineService,
    private readonly workoutKnowledge?: WorkoutKnowledgeResolverService,
    private readonly workoutReasoningEngine?: WorkoutReasoningEngineService,
    private readonly humanContextBuilder?: CoachConversationHumanContextBuilder,
    private readonly routePolicy?: PlanningExecutionRoutePolicyService,
    @Optional() private readonly goalEngine?: UserGoalEngineService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly currentGoalCommit?: CurrentGoalCommitService,
    @Optional()
    private readonly pendingActions?: PendingConversationActionService,
    @Optional()
    private readonly workoutPlanningInputBuilder?: GenerateWorkoutPlanV2InputBuilder,
    @Optional()
    private readonly workoutMutationResolver?: WorkoutPlanMutationResolverService,
    @Optional()
    private readonly nutritionMutation?: ConversationNutritionMutationService,
  ) {}

  async execute(
    userId: string,
    intent: CoachCommandIntent,
    runtime?: CoachPlanningRuntimeContext,
  ): Promise<string> {
    return (await this.executeStructured(userId, intent, runtime)).content;
  }

  async executeStructured(
    userId: string,
    intent: CoachCommandIntent,
    runtime?: CoachPlanningRuntimeContext,
  ): Promise<CoachPlanningExecutionResult> {
    if (
      (runtime?.planningDecision?.goal === 'UPDATE_DIET_PLAN' ||
        runtime?.planningDecision?.recognizedIntent ===
          'DIET_PLAN_UPDATE_REQUEST') &&
      this.nutritionMutation
    ) {
      const result = await this.nutritionMutation.execute({
        userId,
        messageId: runtime.messageId,
        conversationId: runtime.conversationId,
        referenceDate: new Date(runtime.referenceDate ?? new Date()),
        decision: runtime.planningDecision,
      });
      const dispatch: CoachPlanningDispatchResult = Object.freeze({
        content: result.content,
        executor: 'DIET_V2',
        generationCompleted: result.completed,
        fallbackApplied: false,
      });
      const state = this.unavailableReasoning(
        'CANONICAL_INPUT_UNAVAILABLE',
      ).state;
      return Object.freeze<CoachPlanningExecutionResult>({
        content: result.content,
        responseRequired: true,
        selectedSource: 'NUTRITION_V2',
        decision: runtime.planningDecision,
        nutritionReasoning: null,
        workoutReasoning: null,
        longitudinalDecision: null,
        humanContext: null,
        reasoning: { nutrition: state, workout: state, longitudinal: state },
        dispatch,
        metadata: {
          correlationId: runtime.correlationId ?? null,
          operationKey: runtime.messageId,
          executor: dispatch.executor,
          fallbackApplied: false,
          generationCompleted: result.completed,
          routeSelection: {
            nutrition: 'V2',
            workout: null,
            reason: 'NUTRITION_V2_OFFICIAL_ROUTE',
            nutritionPilotStatus: null,
            suppressNutritionShadow: true,
          },
        },
      });
    }
    if (isNutritionCurrentPlanRead(runtime?.currentMessage)) {
      return this.executeCanonicalNutritionRead(userId, intent, runtime);
    }
    if (isWorkoutCurrentPlanRead(runtime?.currentMessage)) {
      return this.executeCanonicalWorkoutRead(userId, intent, runtime);
    }
    let preparation: PreparedV2PlanningContext | null = null;
    let pendingExecutionClaimToken: string | undefined;

    try {
      preparation = await this.prepareV2Decision(userId, intent, runtime);
    } catch (error: unknown) {
      if (error instanceof CurrentGoalPersistenceError) throw error;
      this.logPlanningFailure('PLANNING_PREPARATION', error, {
        userId,
        intent,
        runtime,
      });
      if (intent === 'WORKOUT') {
        return this.workoutPreparationFailureResult(error, runtime);
      }
      // Diet e combined preservam a tolerância anterior nesta fronteira.
    }
    if (intent === 'WORKOUT' && !preparation) {
      const unavailable = new Error(
        'Workout V2 productive preparation unavailable',
      );
      this.logPlanningFailure('WORKOUT_PREPARATION_EMPTY', unavailable, {
        userId,
        intent,
        runtime,
      });
      return this.workoutPreparationFailureResult(unavailable, runtime);
    }

    // Fence the actual effect, including a handoff whose caller intent differs.
    // Read-only and profile acquisition do not create a Workout plan.
    if (
      canGenerateWorkout(
        preparation?.decision,
        preparation?.workoutMutationReady,
      ) &&
      !(await this.authorizeWorkoutEffect(userId, runtime))
    ) {
      const unauthorized = new Error('WORKOUT_EFFECT_NOT_AUTHORIZED');
      this.logPlanningFailure('WORKOUT_EFFECT_AUTHORIZATION', unauthorized, {
        userId,
        intent,
        runtime,
      });
      return this.workoutPreparationFailureResult(unauthorized, runtime);
    }
    const reasoningEnabled = runtime !== undefined;
    const nutrition = reasoningEnabled
      ? this.produceNutritionReasoning(preparation)
      : this.unavailableReasoning('CONVERSATION_LAYER_OFF');
    const workout = reasoningEnabled
      ? this.produceWorkoutReasoning(preparation)
      : this.unavailableReasoning('CONVERSATION_LAYER_OFF');
    const longitudinal = reasoningEnabled
      ? this.unavailableReasoning('CANONICAL_INPUT_UNAVAILABLE')
      : this.unavailableReasoning('CONVERSATION_LAYER_OFF');

    const routeSelection = this.selectRoute(userId, runtime, preparation);
    this.observeRouteSelection(routeSelection, runtime?.correlationId);
    await this.createPendingGoalConfirmation(
      userId,
      intent,
      preparation,
      runtime,
    );
    const goalCommit = await this.commitResolvedGoal(
      userId,
      preparation?.goalResolution,
      runtime,
      routeSelection,
    );
    if (
      runtime?.pendingGoalConfirmation?.resolution.status === 'RESOLVED' &&
      goalCommit !== 'APPLIED' &&
      goalCommit !== 'CONTINUE'
    ) {
      return this.suppressedPendingResult(preparation, routeSelection, runtime);
    }
    if (goalCommit === 'STALE') {
      return this.staleGoalResult(preparation, routeSelection, runtime, userId);
    }
    if (
      runtime?.pendingGoalConfirmation?.resolution.status === 'RESOLVED' &&
      this.pendingActions
    ) {
      const executionClaim =
        await this.pendingActions.claimGoalContinuationExecution({
          userId,
          conversationId: runtime.conversationId,
          actionId: runtime.pendingGoalConfirmation.actionId,
          consumerMessageId: runtime.messageId,
          claimedAt: new Date(),
        });
      if (executionClaim.status === 'IN_PROGRESS') {
        throw new PendingGoalContinuationInProgressError();
      }
      if (executionClaim.status === 'COMPLETED') {
        return this.suppressedPendingResult(
          preparation,
          routeSelection,
          runtime,
        );
      }
      pendingExecutionClaimToken = executionClaim.claimToken;
    }

    await this.acknowledgeWorkoutGeneration(
      userId,
      routeSelection,
      preparation,
      runtime,
    );
    const legacyStartedAt = performance.now();
    let legacySucceeded = true;
    let dispatch: CoachPlanningDispatchResult;
    const continuationOperationKey = this.continuationOperationKey(
      runtime,
      intent,
    );
    try {
      dispatch = await this.dispatcher.dispatchStructured({
        userId,
        legacyIntent: intent,
        decision: preparation?.decision ?? null,
        routeSelection,
        continuationOperationKey,
        currentMessage: runtime?.currentMessage,
        referenceDate: runtime?.referenceDate,
        workoutV2Response: preparation?.workoutV2Response ?? undefined,
        workoutMutationReady: preparation?.workoutMutationReady ?? false,
        nutritionV2:
          routeSelection.nutrition === 'V2' &&
          preparation?.generationInput &&
          runtime?.profileId
            ? {
                generationInput: preparation.generationInput,
                profileId: runtime.profileId,
                correlationId: runtime.correlationId,
                traceId: runtime.traceId,
                continuationOperationKey,
              }
            : undefined,
        workoutV2:
          routeSelection.workout === 'V2' &&
          preparation?.workoutGenerationInput &&
          preparation.workoutProfileId &&
          runtime
            ? {
                generationInput: preparation.workoutGenerationInput,
                profileId: preparation.workoutProfileId,
                correlationId: runtime.correlationId,
                sourceMessageId: runtime.messageId,
                traceId: runtime.traceId,
              }
            : undefined,
      });
      if (
        pendingExecutionClaimToken &&
        !dispatch.generationCompleted &&
        dispatch.executor !== 'COMMERCIAL_LIMIT' &&
        !(intent === 'WORKOUT' && dispatch.workoutDisposition === 'BLOCKED')
      ) {
        throw new Error('PENDING_GOAL_CONTINUATION_GENERATION_INCOMPLETE');
      }
    } catch (error: unknown) {
      legacySucceeded = false;
      if (error instanceof DurableTextPendingError && intent !== 'DIET') {
        if (pendingExecutionClaimToken && runtime) {
          await this.releasePendingExecution(
            userId,
            runtime,
            pendingExecutionClaimToken,
          );
        }
        return this.suppressedPendingResult(
          preparation,
          routeSelection,
          runtime,
        );
      }
      const commercialLimit = error instanceof UsageLimitExceededException;
      this.logPlanningFailure('PLANNING_DISPATCH', error, {
        userId,
        intent,
        runtime,
        domain: routeSelection.nutrition ? 'NUTRITION' : 'WORKOUT',
        selectedRoute:
          routeSelection.nutrition ?? routeSelection.workout ?? 'LEGACY',
        reason: routeSelection.reason,
        userMessage: commercialLimit
          ? 'COMMERCIAL_LIMIT'
          : this.failureCategory(error),
      });
      if (
        pendingExecutionClaimToken &&
        runtime?.pendingGoalConfirmation &&
        !commercialLimit &&
        !(
          intent === 'WORKOUT' &&
          (error instanceof WorkoutPostGenerationValidationError ||
            error instanceof WorkoutDraftCompilationError)
        )
      ) {
        await this.releasePendingExecution(
          userId,
          runtime,
          pendingExecutionClaimToken,
        );
        throw error;
      }
      dispatch = Object.freeze({
        content: commercialLimit
          ? error.friendlyMessage
          : this.failureMessage(error, intent),
        executor: commercialLimit
          ? ('COMMERCIAL_LIMIT' as const)
          : ('FAILURE_FALLBACK' as const),
        generationCompleted: false,
        fallbackApplied: !commercialLimit,
      });
    }

    const legacyContent = dispatch.content;
    const selectedContent = legacyContent;
    const selectedSource: CoachPlanningExecutionResult['selectedSource'] =
      dispatch.executor === 'COMMERCIAL_LIMIT'
        ? 'COMMERCIAL_LIMIT'
        : routeSelection.nutrition === 'V2'
          ? 'NUTRITION_V2'
          : routeSelection.workout === 'V2'
            ? 'WORKOUT_V2'
            : 'LEGACY';
    const suppressShadow =
      routeSelection.suppressNutritionShadow ||
      dispatch.executor === 'COMMERCIAL_LIMIT';

    this.logger.log(
      `Planning route completed: ${JSON.stringify({
        domain: routeSelection.nutrition ? 'NUTRITION' : 'WORKOUT',
        selectedRoute:
          routeSelection.nutrition ?? routeSelection.workout ?? 'LEGACY',
        reason: routeSelection.reason,
        pilotStatus: routeSelection.nutritionPilotStatus,
        correlationId: runtime?.correlationId ?? null,
        executor: dispatch.executor,
        generationCompleted: dispatch.generationCompleted,
        fallbackApplied: dispatch.fallbackApplied,
        responseImplementation: selectedSource,
        durationMs: Math.max(
          0,
          Math.round(performance.now() - legacyStartedAt),
        ),
      })}`,
    );

    if (
      runtime &&
      preparation &&
      this.nutritionShadowRuntime &&
      selectedSource === 'LEGACY' &&
      !suppressShadow
    ) {
      try {
        this.nutritionShadowRuntime.execute({
          source: preparation.source,
          expectedArtifactType: preparation.expectedArtifactType,
          correlationId: runtime.correlationId,
          traceId: runtime.traceId,
          legacy: {
            conversationId: runtime.conversationId,
            messageId: runtime.messageId,
            response: legacyContent,
            responseType: intent,
            durationMs: Math.max(
              0,
              Math.round(performance.now() - legacyStartedAt),
            ),
            provider: null,
            model: null,
            totalTokens: null,
            estimatedCostUsd: null,
            attempts: 1,
            parserSucceeded: legacySucceeded,
            validationSucceeded: legacySucceeded,
          },
        });
      } catch (error: unknown) {
        this.logger.warn(
          `Nutrition Shadow Runtime isolado: ${this.safeMessage(error)}`,
        );
      }
    }

    return Object.freeze({
      content: selectedContent,
      responseRequired: true,
      pendingExecutionClaimToken,
      profileAcquisitionContext: preparation?.profileAcquisitionContext,
      selectedSource,
      decision: preparation?.decision ?? null,
      nutritionReasoning: nutrition.result,
      workoutReasoning: workout.result,
      longitudinalDecision: null,
      humanContext:
        preparation && this.humanContextBuilder
          ? this.humanContextBuilder.build(preparation.snapshot, {
              expectedUserId: userId,
              currentMessage: runtime?.currentMessage,
            })
          : null,
      reasoning: Object.freeze({
        nutrition: nutrition.state,
        workout: workout.state,
        longitudinal: longitudinal.state,
      }),
      dispatch,
      metadata: Object.freeze({
        correlationId: runtime?.correlationId ?? null,
        operationKey: runtime?.messageId ?? null,
        executor: dispatch.executor,
        fallbackApplied: dispatch.fallbackApplied,
        generationCompleted: dispatch.generationCompleted,
        routeSelection,
      }),
    });
  }

  private continuationOperationKey(
    runtime: CoachPlanningRuntimeContext | undefined,
    intent: CoachCommandIntent,
  ): string | undefined {
    const pending = runtime?.pendingGoalConfirmation;
    if (!runtime) return undefined;
    if (intent === 'BOTH') {
      const rootMessageId =
        runtime.originalRequestMessageId ?? runtime.messageId;
      return `combined-continuation:${runtime.conversationId}:${rootMessageId}:nutrition`;
    }
    if (!pending) return undefined;
    return `pending-goal-continuation:${pending.actionId}:${runtime.messageId}:nutrition`;
  }

  private workoutPreparationFailureResult(
    error: unknown,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): CoachPlanningExecutionResult {
    const routeSelection = Object.freeze({
      nutrition: null,
      workout: 'V2' as const,
      reason: 'WORKOUT_V2_PRODUCTIVE_GENERATION' as const,
      nutritionPilotStatus: null,
      suppressNutritionShadow: false,
    });
    const dispatch = Object.freeze({
      content:
        error instanceof WorkoutModalityQuestion || error instanceof MissingWorkoutProfileDetail
          ? error.message
          : this.failureMessage(error, 'WORKOUT'),
      executor: 'FAILURE_FALLBACK' as const,
      generationCompleted: false,
      fallbackApplied: false,
      workoutDisposition:
        error instanceof WorkoutModalityQuestion || error instanceof MissingWorkoutProfileDetail
          ? ('CLARIFICATION' as const)
          : ('BLOCKED' as const),
    });
    const unavailable = this.unavailableReasoning('PRODUCTION_FAILED').state;
    return Object.freeze({
      content: dispatch.content,
      responseRequired: true,
      ...(error instanceof WorkoutModalityQuestion
        ? { clarificationField: 'TRAINING_MODALITY' as const }
        : error instanceof MissingWorkoutProfileDetail ? { clarificationField: error.field } : {}),
      selectedSource: 'WORKOUT_V2' as const,
      decision: null,
      nutritionReasoning: null,
      workoutReasoning: null,
      longitudinalDecision: null,
      humanContext: null,
      reasoning: Object.freeze({
        nutrition: unavailable,
        workout: unavailable,
        longitudinal: unavailable,
      }),
      dispatch,
      metadata: Object.freeze({
        correlationId: runtime?.correlationId ?? null,
        operationKey: runtime?.messageId ?? null,
        executor: dispatch.executor,
        fallbackApplied: false,
        generationCompleted: false,
        routeSelection,
      }),
    });
  }

  private async releasePendingExecution(
    userId: string,
    runtime: CoachPlanningRuntimeContext,
    claimToken: string,
  ): Promise<void> {
    const pending = runtime.pendingGoalConfirmation;
    if (!pending || !this.pendingActions) return;
    try {
      await this.pendingActions.releaseGoalContinuationExecution({
        userId,
        conversationId: runtime.conversationId,
        actionId: pending.actionId,
        consumerMessageId: runtime.messageId,
        claimToken,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Pending continuation release failed: ${this.safeMessage(error)}`,
      );
    }
  }

  private selectRoute(
    userId: string,
    runtime: CoachPlanningRuntimeContext | undefined,
    preparation: PreparedV2PlanningContext | null,
  ): PlanningExecutionRouteSelection {
    const storedRoute = runtime?.pendingGoalConfirmation?.payload.selectedRoute;
    if (runtime?.pendingGoalConfirmation?.continuation && storedRoute) {
      return storedRoute;
    }
    if (this.routePolicy) {
      return this.routePolicy.select({
        userId,
        profileId: runtime?.profileId ?? null,
        decision: preparation?.decision ?? null,
        generationInput: preparation?.generationInput ?? null,
        workoutGenerationInput: preparation?.workoutGenerationInput ?? null,
        workoutMutation: preparation?.workoutMutation ?? false,
      });
    }
    return Object.freeze({
      nutrition: 'LEGACY' as const,
      workout: null,
      reason: 'LEGACY_INTENT_OR_UNSUPPORTED_GOAL' as const,
      nutritionPilotStatus: null,
      suppressNutritionShadow: false,
    });
  }

  private async executeCanonicalNutritionRead(
    userId: string,
    intent: CoachCommandIntent,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<CoachPlanningExecutionResult> {
    const decision = Object.freeze({
      recognizedIntent: CONVERSATION_RECOGNIZED_INTENT.CURRENT_PLAN_REQUEST,
      goal: CONVERSATION_GOAL.SHOW_CURRENT_PLAN,
      reason: 'CURRENT_PLAN_AVAILABLE' as const,
      targetPlan: 'DIET' as const,
      profileCompletionState: 'COMPLETE' as const,
      canExecute: true,
      confidence: 'HIGH' as const,
      selectedProfileField: null,
      metPreconditions: Object.freeze([]),
      missingPreconditions: Object.freeze([]),
      pendingDependencies: Object.freeze([]),
    });
    const routeSelection = Object.freeze({
      nutrition: null,
      workout: null,
      reason: 'NUTRITION_CANONICAL_READ' as const,
      nutritionPilotStatus: null,
      suppressNutritionShadow: true,
    });
    const dispatch = await this.dispatcher.dispatchStructured({
      userId,
      legacyIntent: intent,
      decision,
      routeSelection,
      currentMessage: runtime?.currentMessage,
      referenceDate: runtime?.referenceDate,
    });
    const unavailable = this.unavailableReasoning(
      'CANONICAL_INPUT_UNAVAILABLE',
    ).state;

    return Object.freeze({
      content: dispatch.content,
      responseRequired: true,
      selectedSource: 'NUTRITION_CANONICAL' as const,
      decision,
      nutritionReasoning: null,
      workoutReasoning: null,
      longitudinalDecision: null,
      humanContext: null,
      reasoning: Object.freeze({
        nutrition: unavailable,
        workout: unavailable,
        longitudinal: unavailable,
      }),
      dispatch,
      metadata: Object.freeze({
        correlationId: runtime?.correlationId ?? null,
        operationKey: runtime?.messageId ?? null,
        executor: dispatch.executor,
        fallbackApplied: dispatch.fallbackApplied,
        generationCompleted: dispatch.generationCompleted,
        routeSelection,
      }),
    });
  }

  private async executeCanonicalWorkoutRead(
    userId: string,
    intent: CoachCommandIntent,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<CoachPlanningExecutionResult> {
    const decision = Object.freeze({
      recognizedIntent: CONVERSATION_RECOGNIZED_INTENT.CURRENT_PLAN_REQUEST,
      goal: CONVERSATION_GOAL.SHOW_CURRENT_PLAN,
      reason: 'CURRENT_PLAN_AVAILABLE' as const,
      targetPlan: 'WORKOUT' as const,
      profileCompletionState: 'COMPLETE' as const,
      canExecute: true,
      confidence: 'HIGH' as const,
      selectedProfileField: null,
      metPreconditions: Object.freeze([]),
      missingPreconditions: Object.freeze([]),
      pendingDependencies: Object.freeze([]),
    });
    const routeSelection = Object.freeze({
      nutrition: null,
      workout: 'V2' as const,
      reason: 'WORKOUT_V2_CANONICAL_READ' as const,
      nutritionPilotStatus: null,
      suppressNutritionShadow: true,
    });
    const dispatch = await this.dispatcher.dispatchStructured({
      userId,
      legacyIntent: intent,
      decision,
      routeSelection,
      currentMessage: runtime?.currentMessage,
      referenceDate: runtime?.referenceDate,
    });
    const unavailable = this.unavailableReasoning(
      'CANONICAL_INPUT_UNAVAILABLE',
    ).state;

    return Object.freeze({
      content: dispatch.content,
      responseRequired: true,
      selectedSource: 'WORKOUT_V2' as const,
      decision,
      nutritionReasoning: null,
      workoutReasoning: null,
      longitudinalDecision: null,
      humanContext: null,
      reasoning: Object.freeze({
        nutrition: unavailable,
        workout: unavailable,
        longitudinal: unavailable,
      }),
      dispatch,
      metadata: Object.freeze({
        correlationId: runtime?.correlationId ?? null,
        operationKey: runtime?.messageId ?? null,
        executor: dispatch.executor,
        fallbackApplied: dispatch.fallbackApplied,
        generationCompleted: dispatch.generationCompleted,
        routeSelection,
      }),
    });
  }

  private observeRouteSelection(
    selection: PlanningExecutionRouteSelection,
    correlationId: string | undefined,
  ): void {
    this.logger.debug(
      `Planning route selected: ${JSON.stringify({
        nutrition: selection.nutrition,
        workout: selection.workout,
        reason: selection.reason,
        nutritionPilotStatus: selection.nutritionPilotStatus,
        correlationId: correlationId ?? null,
      })}`,
    );
  }

  private async prepareV2Decision(
    userId: string,
    intent: CoachCommandIntent,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<PreparedV2PlanningContext | null> {
    if (
      !this.snapshotBuilder ||
      !this.intentAdapter ||
      !this.collector ||
      !this.planner
    ) {
      return null;
    }

    const referenceDate = runtime?.referenceDate ?? new Date();
    const goalResolution = runtime?.pendingGoalConfirmation
      ? runtime.pendingGoalConfirmation.resolution
      : runtime?.suppressCurrentGoalResolution
        ? undefined
        : this.goalEngine?.resolveCurrentMessage(runtime?.currentMessage);
    if (intent === 'WORKOUT' && runtime && !runtime.profileId && this.prisma?.user && await this.authorizeWorkoutEffect(userId, runtime)) {
      const profileId = await recoverWorkoutFitnessProfile(this.prisma, userId, new Date(referenceDate));
      if (profileId) runtime = { ...runtime, profileId };
    }
    const canonicalSnapshot = await this.snapshotBuilder.build(
      userId,
      referenceDate,
    );
    const snapshot = this.withPendingRequestContext(
      this.withCurrentDesiredOutcome(canonicalSnapshot, goalResolution),
      runtime?.pendingGoalConfirmation,
    );
    const baseAdaptation = this.intentAdapter.adapt(intent);
    const legacyAdaptation = runtime?.planningDecision
      ? Object.freeze({
          ...baseAdaptation,
          recognizedIntent: runtime.planningDecision.recognizedIntent,
          planTarget: runtime.planningDecision.targetPlan,
        })
      : baseAdaptation;
    const readRequested = this.workoutReadRequested(
      intent,
      runtime?.currentMessage,
    );
    const workoutRequest = intent === 'WORKOUT' || intent === 'BOTH';
    // A resumed request follows the modality the user explicitly chose after it
    // (e.g. "academia" to the confirmation, "sim" to the walking offer).
    const answeredModality = workoutRequest
      ? await this.modalityAnsweredAfterRequest(userId, runtime)
      : null;
    const zone = snapshot.conversation?.timezone;
    const dated =
      intent === 'WORKOUT' && !readRequested && !answeredModality
        ? datedWorkoutSessions(
            runtime?.currentMessage ?? '',
            new Date(referenceDate),
            zone?.status === 'KNOWN' ? zone.value : 'America/Sao_Paulo',
          )
        : undefined;
    if (
      !dated &&
      workoutRequest &&
      !answeredModality &&
      runtime?.planningDecision?.workoutModalityResolution &&
      currentWorkoutModality(runtime.currentMessage ?? '').action ===
        'AMBIGUOUS'
    ) {
      throw new WorkoutModalityQuestion();
    }
    const supplied = answeredModality
      ? this.answeredModalityResolution(answeredModality)
      : runtime?.planningDecision?.workoutModalityResolution;
    const baseWorkoutContext =
      dated && this.workoutPlanningInputBuilder
        ? await this.workoutPlanningInputBuilder.resolveDatedContext(
            runtime?.currentMessage,
            dated,
          )
        : workoutRequest && this.workoutPlanningInputBuilder
          ? supplied
            ? await this.workoutPlanningInputBuilder.resolveDeclaredContext(
                runtime?.currentMessage,
                supplied,
              )
            : await this.workoutPlanningInputBuilder.resolveDeclaredContext(
                runtime?.currentMessage,
              )
          : undefined;
    let mutation: WorkoutPlanMutationResolution = Object.freeze({
      status: 'NOT_A_MUTATION' as const,
    });
    if (
      legacyAdaptation.recognizedIntent ===
        CONVERSATION_RECOGNIZED_INTENT.WORKOUT_PLAN_UPDATE_REQUEST ||
      this.workoutMutationRequested(intent, runtime?.currentMessage)
    ) {
      mutation = this.workoutMutationResolver
        ? await this.workoutMutationResolver.resolve(
            userId,
            runtime?.currentMessage,
            baseWorkoutContext ?? Object.freeze({}),
            runtime
              ? {
                  userId,
                  conversationId: runtime.conversationId,
                  messageId: runtime.messageId,
                  referenceDate: new Date(runtime.referenceDate ?? new Date()),
                }
              : undefined,
          )
        : Object.freeze({
            status: 'CLARIFICATION' as const,
            message:
              'Não consegui preparar a alteração do plano com segurança agora.',
          });
    }
    const adaptation = readRequested
      ? Object.freeze({
          ...legacyAdaptation,
          recognizedIntent: CONVERSATION_RECOGNIZED_INTENT.CURRENT_PLAN_REQUEST,
          planTarget: 'WORKOUT' as const,
        })
      : mutation.status !== 'NOT_A_MUTATION'
        ? Object.freeze({
            ...legacyAdaptation,
            recognizedIntent:
              CONVERSATION_RECOGNIZED_INTENT.WORKOUT_PLAN_UPDATE_REQUEST,
            planTarget: 'WORKOUT' as const,
          })
        : legacyAdaptation;
    const declaredWorkoutContext =
      mutation.status === 'READY'
        ? mutation.recognizedContext
        : readRequested
          ? undefined
          : baseWorkoutContext;
    const workoutV2Response =
      mutation.status === 'CLARIFICATION' ||
      mutation.status === 'NO_CURRENT_PLAN'
        ? mutation.message
        : null;
    const baseProfileAcquisitionContext = this.profileAcquisitionContext(
      declaredWorkoutContext,
      (intent === 'WORKOUT' || intent === 'BOTH') &&
        !readRequested &&
        mutation.status === 'NOT_A_MUTATION',
    );
    const workoutCreation =
      workoutRequest && !readRequested && mutation.status === 'NOT_A_MUTATION';
    const profileAcquisitionContext = workoutCreation
      ? Object.freeze({
          ...productiveWorkoutProfileFacts(
            runtime?.currentMessage ?? '',
            baseProfileAcquisitionContext,
          ),
          ...(await this.runningGate(
            userId,
            snapshot,
            declaredWorkoutContext,
            runtime,
          )),
        })
      : baseProfileAcquisitionContext;
    const adaptiveDecision = this.collector.decide(
      this.collectorInput(snapshot, adaptation, profileAcquisitionContext),
    );
    const plannedDecision = this.planner.plan(
      this.plannerInput(snapshot, adaptation, adaptiveDecision),
    );
    const decision = this.goalDecision(plannedDecision, goalResolution);
    this.logger.debug(
      `Planning V2 preparation completed: ${JSON.stringify({
        legacyIntent: intent,
        recognizedIntent: adaptation.recognizedIntent,
        acquisitionIntent: adaptation.acquisitionIntent,
        planTarget: adaptation.planTarget ?? null,
        plannerGoal: decision.goal,
        plannerReason: decision.reason,
        canExecute: decision.canExecute,
        profileCompletionState: decision.profileCompletionState,
        selectedProfileField: decision.selectedProfileField,
        collectorReason: adaptiveDecision.reason,
        collectorShouldAsk: adaptiveDecision.shouldAsk,
        collectorReadiness: adaptiveDecision.readiness,
        snapshotCompletionOverall: snapshot.completion.overall,
      })}`,
    );
    const source = Object.freeze({
      userId,
      decision,
      snapshot,
      referenceDate,
    });
    const builtInput = this.nutritionPlanningInputBuilder?.build(source);
    const builtWorkoutInput =
      (intent === 'WORKOUT' || intent === 'BOTH') &&
      canGenerateWorkout(decision, mutation.status === 'READY') &&
      adaptation.recognizedIntent !==
        CONVERSATION_RECOGNIZED_INTENT.CURRENT_PLAN_REQUEST &&
      !workoutV2Response &&
      this.workoutPlanningInputBuilder
        ? await this.workoutPlanningInputBuilder.build({
            userId,
            profileId: runtime?.profileId,
            decision,
            declaredContext: declaredWorkoutContext,
            snapshot,
            referenceDate,
            currentMessage: runtime?.currentMessage,
            requestId: runtime?.originalRequestMessageId ?? runtime?.messageId,
            previousPlan:
              mutation.status === 'READY' ? mutation.previousPlan : undefined,
          })
        : null;
    return Object.freeze({
      decision,
      snapshot,
      source,
      generationInput: builtInput ?? null,
      expectedArtifactType: builtInput?.explicitArtifactType ?? null,
      goalResolution,
      workoutGenerationInput: builtWorkoutInput?.generationInput ?? null,
      workoutProfileId: builtWorkoutInput?.profileId ?? null,
      workoutMutation: mutation.status !== 'NOT_A_MUTATION',
      workoutMutationReady: mutation.status === 'READY',
      workoutV2Response,
      profileAcquisitionContext,
    });
  }

  /** Confirmation, capacity and walking-offer gates for a RUNNING request. */
  private async runningGate(
    userId: string,
    snapshot: CoachProfileSnapshot,
    declared: WorkoutRecognizedContext | undefined,
    runtime: CoachPlanningRuntimeContext | undefined,
  ) {
    const declaredModality =
      declared?.modality &&
      (declared.modality.status === 'CONFIRMED' ||
        declared.modality.status === 'INFERRED')
        ? declared.modality.value
        : null;
    const profile = snapshot.training?.preferredModality;
    const profileModality =
      profile &&
      'value' in profile &&
      (profile.status === 'KNOWN' || profile.status === 'INFERRED')
        ? profile.value
        : null;
    const declaredCapacity =
      declared?.currentRunningDistanceKm?.status === 'CONFIRMED'
        ? declared.currentRunningDistanceKm.value
        : null;
    const stored = snapshot.training?.currentRunningDistanceKm;
    const storedCapacity =
      stored && 'value' in stored && stored.status === 'KNOWN'
        ? stored.value
        : null;
    return runningPlanningGate({
      declaredModality: declared?.datedSessions?.some(
        (session) => session.modality === 'RUNNING',
      )
        ? 'RUNNING'
        : declaredModality,
      profileModality,
      profileModalityExplicit:
        declaredModality !== null || profileModality === null
          ? true
          : await this.modalityConfirmedForRequest(userId, runtime),
      runningCapacityKm: declaredCapacity ?? storedCapacity,
    });
  }

  /**
   * A generic request never assumes the saved modality: the user is asked once
   * per request. The answered question of this very request ends that loop,
   * including an unchanged value, which is stored as an inactive row.
   */
  private async modalityConfirmedForRequest(
    userId: string,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<boolean> {
    if (!this.prisma) return true;
    const requestId = runtime?.originalRequestMessageId;
    if (!requestId) return false;
    const cycle = await this.prisma.coachProfileAcquisitionCycle.findFirst({
      where: {
        userId,
        field: CoachProfileAcquisitionField.TRAINING_MODALITY,
        OR: [
          { questionKind: 'RUNNING_MODALITY_CONFIRMATION' },
          { questionKind: { startsWith: 'MODALITY_CONFIRMATION_' } },
        ],
        active: false,
        status: { in: ['ANSWERED', 'COMPLETED'] },
        origin: { endsWith: `:${requestId}` },
      },
      select: { id: true },
    });
    return cycle !== null;
  }

  private async modalityAnsweredAfterRequest(
    userId: string,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<WorkoutModality | null> {
    if (!this.prisma || !runtime?.originalRequestMessageId) return null;
    const cycle = await this.prisma.coachProfileAcquisitionCycle.findFirst({
      where: {
        userId,
        field: CoachProfileAcquisitionField.TRAINING_MODALITY,
        origin: { endsWith: ':' + runtime.originalRequestMessageId },
        status: { in: ['ANSWERED', 'COMPLETED'] },
        answeredAt: { not: null },
      },
      orderBy: { answeredAt: 'desc' },
      select: { answeredAt: true },
    });
    if (!cycle?.answeredAt) return null;
    const answered = await this.prisma.coachProfileFieldValue.findFirst({
      where: {
        userId,
        field: CoachProfileAcquisitionField.TRAINING_MODALITY,
        status: CoachProfileValueStatus.CONFIRMED,
        source: {
          in: [
            CoachProfileValueSource.USER_REPORTED,
            CoachProfileValueSource.USER_CONFIRMED,
          ],
        },
        referenceDate: cycle.answeredAt,
      },
      orderBy: { createdAt: 'desc' },
      select: { textValue: true },
    });
    const value = answered?.textValue;
    const modalities: readonly string[] = Object.values(WORKOUT_MODALITY);
    return value && modalities.includes(value)
      ? (value as WorkoutModality)
      : null;
  }

  private answeredModalityResolution(
    modality: WorkoutModality,
  ): WorkoutModalityResolution {
    return Object.freeze({
      modality,
      confidence: 'HIGH',
      source: 'DETERMINISTIC',
      action: 'PLAN_REQUEST',
      runningTransitionPermission: 'UNSPECIFIED',
      runningTransitionAuthorized: false,
    });
  }

  private workoutReadRequested(
    intent: CoachCommandIntent,
    message: string | undefined,
  ): boolean {
    return intent === 'WORKOUT' && isWorkoutCurrentPlanRead(message);
  }

  private async authorizeWorkoutEffect(
    userId: string,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<boolean> {
    if (
      !this.prisma ||
      !runtime?.currentMessage?.trim() ||
      !userId ||
      !runtime.messageId ||
      !runtime.conversationId
    )
      return false;
    const ownedMessage = (id: string) =>
      this.prisma!.message.findFirst({
        where: {
          id,
          conversationId: runtime.conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          conversation: { userId },
        },
        select: { content: true, timestamp: true },
      });
    const inbound = await ownedMessage(runtime.messageId);
    if (!inbound) return false;
    // A current refusal also revokes the effect of a legitimately bound old request.
    if (
      hasWorkoutEffectRefusal(inbound.content) &&
      !isWorkoutEffectAuthorized(inbound.content)
    )
      return false;
    // A model's shorter request span must never erase safety in the full turn.
    const requiresSafetyResponse = (text: string) =>
      evaluateConversationSafety(
        new ConversationSafetyDetectorService().detect(
          new ConversationMessageNormalizerService().normalize(text),
        ).safety,
      ).routeRequired;
    if (requiresSafetyResponse(inbound.content)) return false;
    if (runtime.pendingGoalConfirmation) {
      if (!this.pendingActions) return false;
      const resolved = await this.pendingActions.findPendingForInbound({
        userId,
        conversationId: runtime.conversationId,
        messageId: runtime.messageId,
        text: inbound.content,
        receivedAt: inbound.timestamp,
      });
      if (
        resolved.status !== 'ACTIONABLE' ||
        resolved.context.actionId !==
          runtime.pendingGoalConfirmation.actionId ||
        resolved.context.operationKey !==
          runtime.pendingGoalConfirmation.operationKey ||
        resolved.context.resolution.status !== 'RESOLVED' ||
        runtime.pendingGoalConfirmation.resolution.status !== 'RESOLVED' ||
        resolved.context.resolution.primaryGoal !==
          runtime.pendingGoalConfirmation.resolution.primaryGoal ||
        resolved.context.originalIntent !==
          runtime.pendingGoalConfirmation.originalIntent ||
        resolved.context.payload.targetPlan !==
          runtime.pendingGoalConfirmation.payload.targetPlan ||
        resolved.context.payload.originalMessage !== runtime.currentMessage
      )
        return false;
      const prefix = 'pending-goal-confirmation:';
      if (!resolved.context.operationKey.startsWith(prefix)) return false;
      const sourceId = resolved.context.operationKey.slice(prefix.length);
      let original = await ownedMessage(sourceId);
      if (original && requiresSafetyResponse(original.content)) return false;
      const requestQuote = resolved.context.payload.originalMessage;
      // Goal clarification can follow a captured profile answer. Resolve its
      // stored acquisition binding instead of trusting a caller's root ID.
      if (original && !original.content.includes(requestQuote)) {
        const token = createHash('sha256')
          .update(sourceId.trim())
          .digest('hex');
        const cycle = await this.prisma.coachProfileAcquisitionCycle.findFirst({
          where: {
            userId,
            active: false,
            completedAt: { lte: original.timestamp },
            OR: [
              { status: 'ANSWERED', resultCode: `ANSWERED:${token}` },
              { status: 'COMPLETED', resultCode: `CONFIRMED:${token}` },
            ],
          },
          select: { origin: true },
        });
        const rootId = cycle?.origin.slice(cycle.origin.lastIndexOf(':') + 1);
        const root = rootId ? await ownedMessage(rootId) : null;
        original = root && root.timestamp <= original.timestamp ? root : null;
      }
      return (
        !!original &&
        original.timestamp <= inbound.timestamp &&
        !requiresSafetyResponse(original.content) &&
        isWorkoutEffectAuthorized(original.content, {
          effect: 'GENERATE',
          requestQuote,
        })
      );
    }
    if (runtime.originalRequestMessageId) {
      const original = await ownedMessage(runtime.originalRequestMessageId);
      if (
        !original ||
        original.timestamp > inbound.timestamp ||
        original.content !== runtime.currentMessage ||
        requiresSafetyResponse(original.content)
      )
        return false;
      // D3: an original request authorized by its own durable interpretation
      // stays authorized on resume; otherwise the deterministic rule applies.
      if (!isWorkoutEffectAuthorized(original.content)) {
        const interpreted = await interpretedWorkoutAuthorization(this.prisma, {
          userId,
          conversationId: runtime.conversationId,
          messageId: runtime.originalRequestMessageId,
        });
        if (
          !interpreted ||
          !isWorkoutEffectAuthorized(original.content, interpreted)
        )
          return false;
      }
      const token = createHash('sha256')
        .update(runtime.messageId.trim())
        .digest('hex');
      const cycle = await this.prisma.coachProfileAcquisitionCycle.findFirst({
        where: {
          userId,
          active: false,
          completedAt: { lte: inbound.timestamp },
          origin: { endsWith: `:${runtime.originalRequestMessageId}` },
          OR: [
            { status: 'ANSWERED', resultCode: `ANSWERED:${token}` },
            { status: 'COMPLETED', resultCode: `CONFIRMED:${token}` },
          ],
        },
        select: { id: true },
      });
      return !!cycle;
    }
    const quote = runtime.workoutEffectAuthorization;
    return (
      (runtime.currentMessage === inbound.content ||
        (!!quote && runtime.currentMessage === quote.requestQuote)) &&
      isWorkoutEffectAuthorized(inbound.content, quote)
    );
  }

  private workoutMutationRequested(
    intent: CoachCommandIntent,
    message: string | undefined,
  ): boolean {
    return isWorkoutMutationRequest(intent, message);
  }

  private async commitResolvedGoal(
    userId: string,
    resolution: CurrentGoalResolution | undefined,
    runtime: CoachPlanningRuntimeContext | undefined,
    routeSelection: PlanningExecutionRouteSelection,
  ): Promise<CurrentGoalCommitResult | PendingGoalConsumptionResult> {
    if (resolution?.status !== 'RESOLVED' || !runtime) {
      return 'NOT_APPLICABLE';
    }
    if (runtime.pendingGoalConfirmation && this.pendingActions) {
      return this.pendingActions.consumeGoalConfirmation({
        userId,
        conversationId: runtime.conversationId,
        consumerMessageId: runtime.messageId,
        referenceDate: runtime.referenceDate,
        context: runtime.pendingGoalConfirmation,
        routeSelection,
      });
    }
    const goalCommit =
      this.currentGoalCommit ??
      (this.prisma ? new CurrentGoalCommitService(this.prisma) : undefined);
    return goalCommit
      ? goalCommit.commit({
          userId,
          operationKey: runtime.messageId,
          referenceDate: runtime.referenceDate,
          resolution,
        })
      : 'NOT_APPLICABLE';
  }

  private goalDecision(
    decision: ConversationGoalDecision,
    resolution: CurrentGoalResolution | undefined,
  ): ConversationGoalDecision {
    if (resolution?.status !== 'REQUIRES_CONFIRMATION') return decision;
    return Object.freeze({
      ...decision,
      recognizedIntent: CONVERSATION_RECOGNIZED_INTENT.CONFIRMATION_REQUIRED,
      goal: CONVERSATION_GOAL.REQUEST_CONFIRMATION,
      reason: 'CONFIRMATION_REQUIRED' as const,
      canExecute: false,
      confidence: 'HIGH' as const,
      selectedProfileField: null,
    });
  }

  private staleGoalResult(
    preparation: PreparedV2PlanningContext | null,
    routeSelection: PlanningExecutionRouteSelection,
    runtime: CoachPlanningRuntimeContext | undefined,
    userId: string,
  ): CoachPlanningExecutionResult {
    const dispatch = Object.freeze({
      content:
        'Já considerei uma atualização de objetivo mais recente. Confirme seu objetivo atual antes de gerar um novo plano.',
      executor: 'NO_GENERATION' as const,
      generationCompleted: false,
      fallbackApplied: false,
    });
    const unavailable = this.unavailableReasoning(
      'CANONICAL_INPUT_UNAVAILABLE',
    ).state;
    return Object.freeze({
      content: dispatch.content,
      responseRequired: true,
      selectedSource: 'LEGACY' as const,
      decision: preparation?.decision ?? null,
      nutritionReasoning: null,
      workoutReasoning: null,
      longitudinalDecision: null,
      humanContext:
        preparation && this.humanContextBuilder
          ? this.humanContextBuilder.build(preparation.snapshot, {
              expectedUserId: userId,
              currentMessage: runtime?.currentMessage,
            })
          : null,
      reasoning: Object.freeze({
        nutrition: unavailable,
        workout: unavailable,
        longitudinal: unavailable,
      }),
      dispatch,
      metadata: Object.freeze({
        correlationId: runtime?.correlationId ?? null,
        operationKey: runtime?.messageId ?? null,
        executor: dispatch.executor,
        fallbackApplied: false,
        generationCompleted: false,
        routeSelection,
      }),
    });
  }

  private async createPendingGoalConfirmation(
    userId: string,
    intent: CoachCommandIntent,
    preparation: PreparedV2PlanningContext | null,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<void> {
    if (
      !this.pendingActions ||
      !runtime ||
      runtime.pendingGoalConfirmation ||
      preparation?.decision.goal !== CONVERSATION_GOAL.REQUEST_CONFIRMATION ||
      preparation.goalResolution?.status !== 'REQUIRES_CONFIRMATION'
    ) {
      return;
    }
    await this.pendingActions.createGoalConfirmation({
      userId,
      conversationId: runtime.conversationId,
      sourceMessageId: runtime.messageId,
      originalIntent: intent,
      originalMessage: runtime.currentMessage ?? '',
      referenceDate: runtime.referenceDate,
      declaredOutcome: preparation.goalResolution.declaredOutcome,
    });
  }

  /** B2: the customer hears back before a generation that can take minutes. */
  private async acknowledgeWorkoutGeneration(
    userId: string,
    routeSelection: PlanningExecutionRouteSelection,
    preparation: PreparedV2PlanningContext | null,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): Promise<void> {
    if (
      !this.prisma ||
      !runtime ||
      routeSelection.workout !== 'V2' ||
      !preparation?.workoutGenerationInput ||
      !preparation.workoutProfileId ||
      !canGenerateWorkout(
        preparation.decision,
        preparation.workoutMutationReady,
      )
    )
      return;
    try {
      await scheduleWorkoutGenerationAck(this.prisma, {
        userId,
        conversationId: runtime.conversationId,
        messageId: runtime.messageId,
        effect:
          preparation.decision.goal === CONVERSATION_GOAL.UPDATE_WORKOUT_PLAN
            ? 'UPDATE'
            : 'GENERATE',
        at: new Date(),
      });
    } catch (error: unknown) {
      // The acknowledgement never blocks or fails the generation itself.
      this.logger.warn({
        event: 'WORKOUT_GENERATION_ACK_FAILED',
        correlationId: runtime.correlationId,
        reason: error instanceof Error ? error.name : 'UNKNOWN',
      });
    }
  }

  private suppressedPendingResult(
    preparation: PreparedV2PlanningContext | null,
    routeSelection: PlanningExecutionRouteSelection,
    runtime: CoachPlanningRuntimeContext | undefined,
  ): CoachPlanningExecutionResult {
    const dispatch = Object.freeze({
      content: '',
      executor: 'NO_GENERATION' as const,
      generationCompleted: false,
      fallbackApplied: false,
    });
    const unavailable = this.unavailableReasoning(
      'CANONICAL_INPUT_UNAVAILABLE',
    ).state;
    return Object.freeze({
      content: '',
      responseRequired: false,
      selectedSource: 'LEGACY' as const,
      decision: preparation?.decision ?? null,
      nutritionReasoning: null,
      workoutReasoning: null,
      longitudinalDecision: null,
      humanContext: null,
      reasoning: Object.freeze({
        nutrition: unavailable,
        workout: unavailable,
        longitudinal: unavailable,
      }),
      dispatch,
      metadata: Object.freeze({
        correlationId: runtime?.correlationId ?? null,
        operationKey: runtime?.messageId ?? null,
        executor: dispatch.executor,
        fallbackApplied: false,
        generationCompleted: false,
        routeSelection,
      }),
    });
  }

  private withPendingRequestContext(
    snapshot: CoachProfileSnapshot,
    pending: PendingGoalConfirmationContext | undefined,
  ): CoachProfileSnapshot {
    const desiredMealCount = pending?.payload.desiredMealCount;
    if (desiredMealCount === null || desiredMealCount === undefined) {
      return snapshot;
    }
    return Object.freeze({
      ...snapshot,
      nutrition: Object.freeze({
        ...snapshot.nutrition,
        desiredMealCount: Object.freeze({
          status: 'KNOWN' as const,
          value: desiredMealCount,
          sources: Object.freeze(['USER' as const]),
        }),
      }),
    });
  }

  private withCurrentDesiredOutcome(
    snapshot: CoachProfileSnapshot,
    resolution: CurrentGoalResolution | undefined,
  ): CoachProfileSnapshot {
    if (!resolution || resolution.status === 'NO_CHANGE') return snapshot;
    if (resolution.status === 'REQUIRES_CONFIRMATION') {
      if (!resolution.declaredOutcome) return snapshot;
      return Object.freeze({
        ...snapshot,
        nutrition: Object.freeze({
          ...snapshot.nutrition,
          desiredOutcome: Object.freeze({
            status: 'REQUIRES_CONFIRMATION' as const,
            value: resolution.declaredOutcome,
            sources: Object.freeze(['USER' as const]),
          }),
        }),
      });
    }
    return Object.freeze({
      ...snapshot,
      nutrition: Object.freeze({
        ...snapshot.nutrition,
        primaryGoal: Object.freeze({
          status: 'KNOWN' as const,
          value: resolution.primaryGoal,
          sources: Object.freeze(['USER' as const]),
        }),
        desiredOutcome: Object.freeze({
          status: 'KNOWN' as const,
          value: resolution.declaredOutcome,
          sources: Object.freeze(['USER' as const]),
        }),
      }),
      training: Object.freeze({
        ...snapshot.training,
        primaryGoal: Object.freeze({
          status: 'KNOWN' as const,
          value: resolution.primaryGoal,
          sources: Object.freeze(['USER' as const]),
        }),
      }),
    });
  }

  private produceNutritionReasoning(
    preparation: PreparedV2PlanningContext | null,
  ): {
    readonly result: NutritionReasoningResult | null;
    readonly state: CoachPlanningReasoningState;
  } {
    const artifactType = preparation?.generationInput?.explicitArtifactType;
    if (!preparation || !artifactType) {
      return this.unavailableReasoning(
        preparation ? 'DOMAIN_NOT_REQUESTED' : 'CANONICAL_INPUT_UNAVAILABLE',
      );
    }
    if (!this.nutritionKnowledge || !this.nutritionReasoningEngine) {
      return this.unavailableReasoning('CANONICAL_INPUT_UNAVAILABLE');
    }
    try {
      const knowledge = this.nutritionKnowledge.resolve(preparation.snapshot);
      const result = this.nutritionReasoningEngine.reason({
        snapshot: preparation.snapshot,
        knowledgePackages: knowledge.packages,
        conversationGoal: preparation.decision,
        artifactType,
      });
      return Object.freeze({
        result,
        state: this.observedReasoning(),
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Nutrition Reasoning oficial isolado: ${this.safeMessage(error)}`,
      );
      return this.unavailableReasoning('PRODUCTION_FAILED');
    }
  }

  private produceWorkoutReasoning(
    preparation: PreparedV2PlanningContext | null,
  ): {
    readonly result: WorkoutReasoningResult | null;
    readonly state: CoachPlanningReasoningState;
  } {
    if (!preparation || !this.isWorkoutGoal(preparation.decision)) {
      return this.unavailableReasoning(
        preparation ? 'DOMAIN_NOT_REQUESTED' : 'CANONICAL_INPUT_UNAVAILABLE',
      );
    }
    if (!this.workoutKnowledge || !this.workoutReasoningEngine) {
      return this.unavailableReasoning('CANONICAL_INPUT_UNAVAILABLE');
    }
    try {
      const knowledgeResolution = this.workoutKnowledge.resolve(
        preparation.snapshot,
      );
      const result = this.workoutReasoningEngine.reason({
        snapshot: preparation.snapshot,
        knowledgeResolution,
        conversationGoal: preparation.decision,
        artifactType: WORKOUT_ARTIFACT_TYPE.WEEKLY_PLAN,
        recognizedModality: null,
      });
      return Object.freeze({
        result,
        state: this.observedReasoning(),
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Workout Reasoning oficial isolado: ${this.safeMessage(error)}`,
      );
      return this.unavailableReasoning('PRODUCTION_FAILED');
    }
  }

  private isWorkoutGoal(decision: ConversationGoalDecision): boolean {
    return (
      decision.goal === 'GENERATE_WORKOUT_PLAN' ||
      decision.goal === 'GENERATE_COMBINED_PLANS'
    );
  }

  private observedReasoning(): CoachPlanningReasoningState {
    return Object.freeze({
      reasoningAppliedToGeneration: false,
      reasoningObservedOnly: true,
      reasoningUnavailable: false,
      unavailableReason: null,
    });
  }

  private unavailableReasoning(
    unavailableReason: NonNullable<
      CoachPlanningReasoningState['unavailableReason']
    >,
  ): {
    readonly result: null;
    readonly state: CoachPlanningReasoningState;
  } {
    return Object.freeze({
      result: null,
      state: Object.freeze({
        reasoningAppliedToGeneration: false,
        reasoningObservedOnly: false,
        reasoningUnavailable: true,
        unavailableReason,
      }),
    });
  }

  private collectorInput(
    snapshot: CoachProfileSnapshot,
    adaptation: LegacyCoachIntentAdaptation,
    conversationContext: ProfileAcquisitionConversationContext = Object.freeze(
      {},
    ),
  ): CoachAdaptiveProfileCollectorInput {
    const noInteractions = Object.freeze([]);

    return Object.freeze({
      snapshot,
      intent: adaptation.acquisitionIntent,
      conversationContext,
      memory: Object.freeze({ interactions: noInteractions }),
      recentHistory: Object.freeze({
        currentLogicalTurn: 0,
        interactions: noInteractions,
      }),
    });
  }

  private profileAcquisitionContext(
    recognized: WorkoutRecognizedContext | undefined,
    requiresWorkoutCalendar = false,
  ): ProfileAcquisitionConversationContext {
    if (!recognized) return Object.freeze({ requiresWorkoutCalendar });
    const modality = this.explicitWorkoutValue(recognized.modality);

    return Object.freeze({
      modality: modality
        ? Object.freeze({
            value: profileAcquisitionModalityFromWorkoutModality(
              modality.value,
            ),
            evidence: modality.evidence,
          })
        : undefined,
      experience: this.explicitWorkoutValue(recognized.experience),
      environment: this.explicitWorkoutValue(recognized.environment),
      equipment: this.explicitWorkoutValue(recognized.equipment),
      weeklyFrequency: this.explicitWorkoutValue(recognized.weeklyFrequency),
      sessionDurationMinutes: this.explicitWorkoutValue(
        recognized.sessionDurationMinutes,
      ),
      requiresRunningDistanceProfile:
        modality?.value === WORKOUT_MODALITY.RUNNING &&
        recognized.objective?.status !== 'NOT_SET' &&
        recognized.objective?.value === 'COMPLETE_DISTANCE',
      requiresWorkoutCalendar: requiresWorkoutCalendar && !recognized.datedSessions?.length,
    });
  }

  private explicitWorkoutValue<T>(
    value: WorkoutPlanningValue<T> | undefined,
  ): ProfileAcquisitionContextValue<T> | undefined {
    if (!value || (value.status !== 'CONFIRMED' && value.status !== 'INFERRED'))
      return undefined;
    return Object.freeze({
      value: value.value,
      evidence:
        value.status === 'CONFIRMED'
          ? ('EXPLICIT' as const)
          : ('INFERRED' as const),
    });
  }

  private plannerInput(
    snapshot: CoachProfileSnapshot,
    adaptation: LegacyCoachIntentAdaptation,
    adaptiveDecision: ProfileAcquisitionDecision,
  ): ConversationGoalPlannerInput {
    return Object.freeze({
      snapshot,
      adaptiveDecision,
      recognizedIntent: adaptation.recognizedIntent,
      completion: snapshot.completion,
      conversationContext: Object.freeze({
        planTarget: adaptation.planTarget ?? undefined,
        progressContextAvailable: this.progressAvailable(snapshot),
        confirmationRequired: false,
      }),
      recentHistory: Object.freeze({
        currentLogicalTurn: 0,
        entries: Object.freeze([]),
      }),
    });
  }

  private progressAvailable(snapshot: CoachProfileSnapshot): boolean {
    return (
      'value' in snapshot.longitudinal.latestProgressWeightKg ||
      'value' in snapshot.longitudinal.goalProgression ||
      'value' in snapshot.longitudinal.nutritionEvolution
    );
  }

  /** Which safe user-facing message a failure maps to (logged, never the text). */
  private failureCategory(
    error: unknown,
  ): 'SUBSCRIPTION' | 'PROFILE' | 'GENERIC' {
    const message = error instanceof Error ? error.message : '';
    if (/assinatura|acesso|subscription|forbidden/i.test(message))
      return 'SUBSCRIPTION';
    if (/perfil fitness|perfil/i.test(message)) return 'PROFILE';
    return 'GENERIC';
  }

  /**
   * Logs the real cause behind the generic user message: operation, internal ids,
   * error class/code and a redacted message. Never phone, conversation text or
   * health data; the stack only at debug level.
   */
  private logPlanningFailure(
    operation: string,
    error: unknown,
    context: {
      readonly userId: string;
      readonly intent: CoachCommandIntent;
      readonly runtime: CoachPlanningRuntimeContext | undefined;
      readonly domain?: string;
      readonly selectedRoute?: string;
      readonly reason?: string;
      readonly userMessage?: string;
    },
  ): void {
    this.logger.warn(
      `Planning failure: ${JSON.stringify({
        operation,
        userId: context.userId,
        conversationId: context.runtime?.conversationId ?? null,
        messageId: context.runtime?.messageId ?? null,
        correlationId: context.runtime?.correlationId ?? null,
        intent: context.intent,
        domain: context.domain ?? null,
        selectedRoute: context.selectedRoute ?? null,
        reason: context.reason ?? null,
        userMessage: context.userMessage ?? this.failureCategory(error),
        ...describePlanningFailure(error),
      })}`,
    );
    const stack = redactedStack(error);
    if (stack)
      this.logger.debug(`Planning failure stack (${operation}): ${stack}`);
  }

  private failureMessage(error: unknown, intent: CoachCommandIntent): string {
    const category = this.failureCategory(error);

    if (category === 'SUBSCRIPTION') {
      return 'Para gerar seu plano personalizado, sua assinatura precisa estar ativa. Assim que o acesso estiver liberado, eu continuo daqui.';
    }

    if (category === 'PROFILE') {
      return 'Ainda preciso do seu perfil completo para gerar um plano seguro e personalizado. Conclua o onboarding e me peça novamente.';
    }

    const target =
      intent === 'DIET'
        ? 'seu plano alimentar'
        : intent === 'WORKOUT'
          ? 'seu treino'
          : 'seus planos';
    return `Tive uma falha ao gerar ${target} agora. Tente novamente em alguns instantes que eu continuo te ajudando.`;
  }

  private safeMessage(error: unknown): string {
    return (
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : 'falha Shadow não identificada'
    ).slice(0, 1_000);
  }
}
