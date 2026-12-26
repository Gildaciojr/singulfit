import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AIJobStatus, AIJobType, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  isWorkoutV15FallbackOrigin,
  isRecoverableWorkoutV15Rejection,
  type WorkoutV15FallbackOrigin,
} from './workout-fallback-origin.policy';
import { AIService, AITextOperationError } from '../../ai/ai.service';
import type { WorkoutApplicationExecutionInputV2 } from './execution/workout-application-execution.contract';
import {
  durableTextOperation,
  DurableTextPendingError,
} from '../../ai/durable-text-operation.contract';
import { AuditService } from '../../observability/audit.service';
import { WorkoutPromptActivationService } from './workout-prompt-activation.service';
import { WORKOUT_PLAN_GENERATION } from '../../entitlements/entitlement.constants';
import { WorkoutArtifactResolverService } from './workout-artifact-resolver.service';
import { freezeWorkoutPlanV2 } from './workout-plan-v2.freeze';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import {
  buildWorkoutWeeklyBlueprint,
  withWeeklyFactProposals,
  workoutWeeklyProgramSchema,
  type WorkoutWeeklyBlueprint,
} from './workout-weekly-program.contract';
import {
  compileWorkoutWeeklyProgram,
  isWeeklyVolumeReduction,
  WEEKLY_PROGRESSION_TEXT_REPAIR_GUIDANCE,
  WEEKLY_RUNNING_TEXT_REPAIR_GUIDANCE,
  WEEKLY_ENDURANCE_MODE_REPAIR_GUIDANCE,
  WEEKLY_VOLUME_REPAIR_GUIDANCE,
  WEEKLY_TIME_BUDGET_REPAIR_GUIDANCE,
  weeklyProgramRepairAllowed,
  weeklyProgramRunningTextFindings,
} from './workout-weekly-program.compiler';
import {
  compileWorkoutDraftV14,
  parseWorkoutDraftV14,
  WorkoutDraftCompilationError,
  workoutDraftRepairAllowed,
  workoutDraftContextV14,
} from './workout-v14.compiler';
import { applyWorkoutTargetedMutation } from './workout-targeted-mutation.policy';
import { canonicalizeWorkoutTimedDurations } from './workout-timed-duration.canonicalizer';
import { reconcileWorkoutPrescriptions } from './workout-prescription.policy';
import {
  NATIVE_EXECUTION_REPAIR,
  nativeExecutionRepairReference,
  persistedNativeExecutionRepairReference,
  matchesNativeExecutionRepair,
} from './workout-native-execution-repair.policy';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import type {
  GeneratedWorkoutPlanV2Candidate,
  WorkoutPlanV2,
  WorkoutPlanValidationResult,
} from './workout-plan-v2.contract';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import type {
  GenerateWorkoutPlanV2Input,
  PreparedWorkoutPlanningV2,
  WorkoutPlanningGenerationResult,
  WorkoutPlanningStoredAIJobResult,
} from './workout-planning-generation.contract';
import { WorkoutPlanningReadinessService } from './workout-planning-readiness.service';
import { WorkoutPlanningSafetyService } from './workout-planning-safety.service';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import {
  WORKOUT_PLANNING_V2_PROMPT,
  WORKOUT_PLANNING_V2_PROMPT_V9,
  WORKOUT_PLANNING_V2_PROMPT_V11,
  WORKOUT_PLANNING_V2_PROMPT_V12,
  WORKOUT_PLANNING_V2_PROMPT_V13,
  WORKOUT_PLANNING_V2_PROMPT_V14,
  WORKOUT_PLANNING_V2_PROMPT_V10,
  workoutSchemaForAuthorizedEquipment,
} from './workout-planning-v2.prompt.definition';

export const WORKOUT_PLANNING_V2_EXECUTION_REVISION =
  'ai-first-v10-weekday-v1' as const;

export class WorkoutPostGenerationValidationError extends BadGatewayException {
  constructor(readonly validation: WorkoutPlanValidationResult) {
    super(
      `Treino V2 reprovado: ${validation.issues
        .filter((issue) => issue.severity === 'ERROR')
        .map((issue) => issue.code)
        .join(',')}`,
    );
  }
}

@Injectable()
export class WorkoutPlanningEngineV2Service {
  private readonly logger = new Logger(WorkoutPlanningEngineV2Service.name);
  private readonly parser = new WorkoutPlanV2Parser();
  private readonly preparedInputs = new WeakMap<
    GenerateWorkoutPlanV2Input,
    PreparedWorkoutPlanningV2
  >();
  constructor(
    private readonly resolver: WorkoutArtifactResolverService,
    private readonly readiness: WorkoutPlanningReadinessService,
    private readonly contextBuilder: WorkoutPlanningContextBuilder,
    private readonly strategyBuilder: WorkoutPlanningStrategyService,
    private readonly safety: WorkoutPlanningSafetyService,
    private readonly validator: WorkoutPlanV2Validator,
    private readonly aiService: AIService,
    @Optional() private readonly audit: AuditService | undefined = undefined,
    private readonly promptActivation: WorkoutPromptActivationService,
  ) {}

  prepare(input: GenerateWorkoutPlanV2Input): PreparedWorkoutPlanningV2 {
    // The scoped policy is part of current V15 admission. Legacy V9-V12
    // operations keep their established preflight and immutable identities.
    const recognizedContext =
      input.recognizedContext.experienceScopePolicy &&
      this.promptActivation.isV15Authorized?.(input.userId) !== true
        ? { ...input.recognizedContext, experienceScopePolicy: undefined }
        : input.recognizedContext;
    const modality =
      input.recognizedContext.modality?.status === 'NOT_SET'
        ? undefined
        : input.recognizedContext.modality?.value;
    const resolution = this.resolver.resolve({
      decision: input.decision,
      explicitArtifactType: input.recognizedContext.artifactType,
      explicitModality: modality,
    });
    if (!resolution.artifactType || !resolution.modality)
      return Object.freeze({
        resolution,
        readiness: null,
        context: null,
        strategy: null,
        safety: null,
      });
    const readiness = this.readiness.evaluate(
      input.snapshot,
      resolution.artifactType,
      resolution.modality,
      recognizedContext,
      input.previousPlan !== undefined,
    );
    const context = this.frozenCopy(
      this.contextBuilder.build({
        snapshot: input.snapshot,
        artifactType: resolution.artifactType,
        modality: resolution.modality,
        recognizedContext,
        referenceDate: input.referenceDate,
        progressEvidence: input.progressEvidence,
        previousPlan: input.previousPlan,
      }),
    );
    const strategy = this.strategyBuilder.build(context);
    const safety = this.safety.evaluateBeforeGeneration(
      input.snapshot,
      readiness,
    );
    const prepared = Object.freeze({
      resolution,
      readiness,
      context,
      strategy,
      safety,
    });
    this.preparedInputs.set(input, prepared);
    return prepared;
  }

  async generate(
    input: GenerateWorkoutPlanV2Input,
  ): Promise<WorkoutPlanningGenerationResult> {
    return this.generateCandidate(input);
  }

  async deferCandidatePersistence(
    generation: WorkoutPlanningGenerationResult,
  ): Promise<void> {
    // A failed publish is also recoverable from the persisted durable context.
    await this.aiService
      .enqueueWorkoutCompletion(generation.aiJobId)
      .catch(() => undefined);
  }

  async failCandidate(
    generation: WorkoutPlanningGenerationResult,
    error: unknown,
  ): Promise<void> {
    if (generation.completion)
      await this.aiService.failJob(
        generation.aiJobId,
        error,
        generation.completion.response,
        undefined,
        generation.storedResult,
      );
  }

  async generateCandidate(
    input: GenerateWorkoutPlanV2Input,
    preflightPrepared?: PreparedWorkoutPlanningV2,
    continuation?: {
      readonly applicationInput: WorkoutApplicationExecutionInputV2;
      readonly pollWindowMs?: number;
    },
  ): Promise<WorkoutPlanningGenerationResult> {
    const probe = { newV15: false };
    try {
      return await this.generateCandidateOnce(
        input,
        preflightPrepared,
        continuation,
        probe,
        false,
      );
    } catch (error: unknown) {
      // Only V15 operations born with this policy (including durable resumes)
      // whose draft was rejected may fall back. Historical operations cannot.
      // failed V15 job already reversed its usage, and V12 runs under its own
      // operation key, validator and safety gates. Off unless explicitly enabled.
      if (
        !probe.newV15 ||
        this.promptActivation.isV12FallbackEnabled?.() !== true ||
        !(
          error instanceof WorkoutPostGenerationValidationError ||
          error instanceof WorkoutDraftCompilationError
        )
      )
        throw error;
      this.logger.warn({
        event: 'WORKOUT_V15_FALLBACK_TO_V12',
        issues: error.validation.issues.map((i) => i.code).slice(0, 12),
      });
      return this.generateCandidateOnce(
        input,
        preflightPrepared,
        continuation,
        { newV15: false },
        true,
      );
    }
  }

  private async generateCandidateOnce(
    input: GenerateWorkoutPlanV2Input,
    preflightPrepared: PreparedWorkoutPlanningV2 | undefined,
    continuation:
      | {
          readonly applicationInput: WorkoutApplicationExecutionInputV2;
          readonly pollWindowMs?: number;
        }
      | undefined,
    probe: { newV15: boolean },
    forceV12: boolean,
  ): Promise<WorkoutPlanningGenerationResult> {
    if (
      preflightPrepared &&
      this.preparedInputs.get(input) !== preflightPrepared
    )
      throw new BadRequestException(
        'Prepared workout context does not belong to input',
      );
    let prepared = preflightPrepared ?? this.prepare(input);
    let effectiveInput = input;
    if (!prepared.context || !prepared.strategy || !prepared.safety)
      throw new BadRequestException(
        `Artefato de treino não resolvido: ${prepared.resolution.reason}`,
      );
    if (
      prepared.safety.outcome !== 'ALLOWED' &&
      prepared.safety.outcome !== 'LIMITED'
    )
      throw new BadRequestException(
        `Geração de treino bloqueada: ${prepared.safety.outcome}`,
      );
    const basePayload = Object.freeze({
      schemaVersion: 2 as const,
      currentRequest: this.frozenCopy(input.currentRequest ?? { text: '' }),
      context: prepared.context,
      strategy: prepared.strategy,
      safetyPolicy: Object.freeze({
        noDiagnosis: true,
        noRehabilitation: true,
        noExactLoad: !prepared.strategy.intensityPolicy.exactLoadAllowed,
        noExactPace: !prepared.strategy.intensityPolicy.exactPaceAllowed,
        noExactPower: !prepared.strategy.intensityPolicy.exactPowerAllowed,
      }),
    });
    let payload: typeof basePayload & {
      readonly weeklyBlueprint?: WorkoutWeeklyBlueprint;
    } = basePayload;
    let canonical = this.canonicalJson(payload);
    const identity = input.currentRequest?.requestId
      ? `request:${input.currentRequest.requestId}`
      : canonical;
    const legacyPrepared =
      !input.currentRequest?.requestId && input.legacyV9RecognizedContext
        ? this.prepare({
            ...input,
            recognizedContext: input.legacyV9RecognizedContext,
          })
        : prepared;
    // Historical operation identities retain the pre-capability envelope. This
    // changes version selection only, never durable state, claims or attempts.
    const historicalPayload = {
      ...payload,
      strategy: {
        ...prepared.strategy,
        intensityPolicy: {
          scale: prepared.strategy.intensityPolicy.scale,
          minimum: prepared.strategy.intensityPolicy.minimum,
          maximum: prepared.strategy.intensityPolicy.maximum,
          qualitativeLevel: prepared.strategy.intensityPolicy.qualitativeLevel,
          exactLoadAllowed: false,
          exactPaceAllowed: false,
          exactPowerAllowed: false,
        },
      },
      safetyPolicy: {
        noDiagnosis: true,
        noRehabilitation: true,
        noExactLoad: true,
        noExactPace: true,
        noExactPower: true,
      },
    };
    const historicalIdentity = input.currentRequest?.requestId
      ? identity
      : this.canonicalJson(historicalPayload);
    const legacyIdentity = input.currentRequest?.requestId
      ? identity
      : this.canonicalJson({
          ...historicalPayload,
          context: legacyPrepared.context,
          strategy: legacyPrepared.strategy
            ? {
                ...legacyPrepared.strategy,
                intensityPolicy: {
                  scale: legacyPrepared.strategy.intensityPolicy.scale,
                  minimum: legacyPrepared.strategy.intensityPolicy.minimum,
                  maximum: legacyPrepared.strategy.intensityPolicy.maximum,
                  qualitativeLevel:
                    legacyPrepared.strategy.intensityPolicy.qualitativeLevel,
                  exactLoadAllowed: false,
                  exactPaceAllowed: false,
                  exactPowerAllowed: false,
                },
              }
            : null,
        });
    const legacyKey = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:9:ai-first-v9-bounded-repair-v1:${legacyIdentity}`).digest('hex')}`;
    const v11Key = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:11:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:${historicalIdentity}`).digest('hex')}`;
    const v12Key = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:12:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:${identity}`).digest('hex')}`;
    const v12 =
      typeof this.aiService.findWorkoutOperation === 'function'
        ? await this.aiService.findWorkoutOperation(input.userId, v12Key)
        : null;
    const v11 =
      !v12 && typeof this.aiService.findWorkoutOperation === 'function'
        ? await this.aiService.findWorkoutOperation(input.userId, v11Key)
        : null;
    const v10Key = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:10:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:${historicalIdentity}`).digest('hex')}`;
    const v10 =
      !v12 && !v11 && typeof this.aiService.findWorkoutOperation === 'function'
        ? await this.aiService.findWorkoutOperation(input.userId, v10Key)
        : null;
    const legacy =
      !v12 &&
      !v11 &&
      !v10 &&
      typeof this.aiService.findWorkoutOperation === 'function'
        ? await this.aiService.findWorkoutOperation(input.userId, legacyKey)
        : null;
    // V13 used the tightened strategy in its no-requestId identity. Rebuild it
    // without changing older V9-V12 lookup keys or reopening terminal jobs.
    const v13Payload = {
      ...payload,
      strategy: this.strategyBuilder.build(prepared.context, 13),
    };
    const v13Identity = input.currentRequest?.requestId
      ? identity
      : this.canonicalJson(v13Payload);
    const v13Key = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:13:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:${v13Identity}`).digest('hex')}`;
    const v13 =
      !v12 &&
      !v11 &&
      !v10 &&
      !legacy &&
      typeof this.aiService.findWorkoutOperation === 'function'
        ? await this.aiService.findWorkoutOperation(input.userId, v13Key)
        : null;
    const v14Context = workoutDraftContextV14(
      prepared.context,
      input.recognizedContext.objective !== undefined &&
        input.recognizedContext.objective.status !== 'NOT_SET',
    );
    const v14Identity = input.currentRequest?.requestId
      ? identity
      : this.canonicalJson({
          ...payload,
          context: v14Context,
          strategy: this.strategyBuilder.build(v14Context, 13),
        });
    const v14Key = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:14:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:${v14Identity}`).digest('hex')}`;
    const v14 =
      !v13 &&
      !v12 &&
      !v11 &&
      !v10 &&
      !legacy &&
      typeof this.aiService.findWorkoutOperation === 'function'
        ? await this.aiService.findWorkoutOperation(input.userId, v14Key)
        : null;
    // Admission flags govern NEW operations. An existing V15 operation retains
    // its immutable identity after revocation, including pending/terminal jobs.
    const v15Context = withWeeklyFactProposals(v14Context);
    const v15Identity = input.currentRequest?.requestId
      ? identity
      : this.canonicalJson({
          ...payload,
          context: v15Context,
          strategy: this.strategyBuilder.build(v15Context, 13),
        });
    const v15Key = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:15:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:${v15Identity}`).digest('hex')}`;
    // The fallback never reuses the V15 operation that was just rejected.
    const v15 =
      !forceV12 &&
      !v14 &&
      !v13 &&
      !v12 &&
      !v11 &&
      !v10 &&
      !legacy &&
      typeof this.aiService.findWorkoutOperation === 'function'
        ? await this.aiService.findWorkoutOperation(input.userId, v15Key)
        : null;
    const newDefinition =
      !forceV12 &&
      this.promptActivation.isV15Authorized?.(input.userId) === true
        ? WORKOUT_PLANNING_V2_PROMPT
        : WORKOUT_PLANNING_V2_PROMPT_V12;
    const definition = v15
      ? WORKOUT_PLANNING_V2_PROMPT
      : v14
        ? WORKOUT_PLANNING_V2_PROMPT_V14
        : v13
          ? WORKOUT_PLANNING_V2_PROMPT_V13
          : v12
            ? WORKOUT_PLANNING_V2_PROMPT_V12
            : v11
              ? WORKOUT_PLANNING_V2_PROMPT_V11
              : v10
                ? WORKOUT_PLANNING_V2_PROMPT_V10
                : legacy
                  ? WORKOUT_PLANNING_V2_PROMPT_V9
                  : newDefinition;
    probe.newV15 =
      !v15 &&
      !v14 &&
      !v13 &&
      !v12 &&
      !v11 &&
      !v10 &&
      !legacy &&
      definition.version >= 15;
    let circuitDosePolicy: 'PRESERVE_AUTHORED_V1' | undefined = probe.newV15
      ? 'PRESERVE_AUTHORED_V1'
      : undefined;
    // Never activate V15 while replaying historical operations. New jobs use
    // the active prompt belonging to their selected, version-specific name.
    if (!v15 && !v14 && !v13 && !v12 && !v11 && !v10 && !legacy)
      await this.promptActivation.ensureActive(newDefinition);
    if (legacy) {
      prepared = legacyPrepared;
      if (!prepared.context || !prepared.strategy || !prepared.safety)
        throw new ServiceUnavailableException(
          'Legacy workout context unavailable',
        );
      effectiveInput = {
        ...input,
        recognizedContext:
          input.legacyV9RecognizedContext ?? input.recognizedContext,
      };
      payload = {
        ...payload,
        context: prepared.context,
        strategy: prepared.strategy,
      };
      canonical = this.canonicalJson(payload);
    }
    if (definition.version >= 13 && prepared.context) {
      const context =
        definition.version >= 14
          ? workoutDraftContextV14(
              prepared.context,
              input.recognizedContext.objective !== undefined &&
                input.recognizedContext.objective.status !== 'NOT_SET',
            )
          : prepared.context;
      const effectiveContext =
        definition.version >= 15 ? withWeeklyFactProposals(context) : context;
      const strategy = this.strategyBuilder.build(effectiveContext, 13);
      prepared = { ...prepared, context: effectiveContext, strategy };
      payload = { ...payload, context: effectiveContext, strategy };
      canonical = this.canonicalJson(payload);
    }
    const effectiveIdentity = input.currentRequest?.requestId
      ? identity
      : canonical;
    if (definition.version >= 15 && prepared.context && prepared.strategy) {
      payload = {
        ...payload,
        weeklyBlueprint: buildWorkoutWeeklyBlueprint(
          prepared.context,
          prepared.strategy,
          payload.currentRequest.text,
        ),
      };
      canonical = this.canonicalJson(payload);
    }
    const operationKey = v15
      ? v15Key
      : v14
        ? v14Key
        : v13
          ? v13Key
          : v12
            ? v12Key
            : v11
              ? v11Key
              : v10
                ? v10Key
                : legacy
                  ? legacyKey
                  : `workout-planning-v2:${createHash('sha256').update(`${input.userId}:${definition.version}:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:${effectiveIdentity}`).digest('hex')}`;
    if (input.recognizedContext.mutation?.kind === 'EXERCISE_SUBSTITUTION') {
      const key = input.recognizedContext.mutation.sourceActivityKey;
      const matches = input.previousPlan?.sessions.flatMap((session) =>
        session.blocks.flatMap((block) =>
          block.activities.filter((activity) => activity.activityKey === key),
        ),
      );
      if (
        !input.previousPlan?.generationMetadata.aiJobId ||
        matches?.length !== 1
      )
        throw new BadRequestException(
          'Workout mutation source/target mismatch',
        );
    }
    const job =
      v15 ??
      v14 ??
      v13 ??
      v12 ??
      v11 ??
      v10 ??
      legacy ??
      (await this.aiService.createStandaloneJob({
        userId: input.userId,
        type: AIJobType.WORKOUT,
        promptName: definition.name,
        operationKey,
        ...(input.previousPlan &&
        input.recognizedContext.mutation?.kind === 'EXERCISE_SUBSTITUTION' &&
        input.recognizedContext.mutation.sourcePlanId &&
        input.recognizedContext.mutation.sourceActivityKey
          ? {
              generationScope: {
                kind: 'TARGETED' as const,
                sourcePlanId: input.recognizedContext.mutation.sourcePlanId,
                sourceAIJobId: input.previousPlan.generationMetadata.aiJobId,
                targetKey: input.recognizedContext.mutation.sourceActivityKey,
              },
            }
          : { usageEntitlementCode: WORKOUT_PLAN_GENERATION }),
      }));
    if (
      job.promptVersion?.version !== definition.version ||
      job.promptVersion?.name !== definition.name
    ) {
      const error = new ServiceUnavailableException(
        'WORKOUT_PROMPT_VERSION_MISMATCH',
      );
      await this.aiService.failJob(job.id, error);
      throw error;
    }
    const durable = durableTextOperation(job.result);
    if (durable) {
      const frozen = JSON.parse(durable.executionContext) as {
        prepared: PreparedWorkoutPlanningV2;
        recognizedContext: GenerateWorkoutPlanV2Input['recognizedContext'];
        previousPlan: WorkoutPlanV2 | null;
        fallbackOrigin?: WorkoutV15FallbackOrigin;
        circuitDosePolicy?: 'PRESERVE_AUTHORED_V1';
      };
      if (
        !frozen.prepared?.context ||
        !frozen.prepared.strategy ||
        !frozen.prepared.safety
      )
        throw new ServiceUnavailableException(
          'Frozen workout execution context unavailable',
        );
      prepared = this.frozenCopy(frozen.prepared);
      effectiveInput = {
        ...input,
        recognizedContext: frozen.recognizedContext,
        previousPlan: frozen.previousPlan ?? undefined,
      };
      canonical = durable.requestInput;
      payload = JSON.parse(canonical) as typeof payload;
      circuitDosePolicy =
        frozen.circuitDosePolicy === 'PRESERVE_AUTHORED_V1'
          ? frozen.circuitDosePolicy
          : undefined;
      if (
        definition.version >= 15 &&
        isWorkoutV15FallbackOrigin(frozen.fallbackOrigin, {
          userId: input.userId,
          operationKey,
          requestId: input.currentRequest?.requestId,
        })
      )
        probe.newV15 = true;
    }
    if (job.status === AIJobStatus.COMPLETED) {
      const stored = this.stored(job.result);
      if (!stored)
        throw new ServiceUnavailableException(
          'Resultado idempotente do treino V2 indisponível',
        );
      const output = this.finalize(
        this.parser.parse(stored.candidateOutput),
        prepared,
        {
          engineVersion: 2,
          promptVersionId: job.promptVersionId,
          aiJobId: job.id,
          operationKey,
          model: stored.model,
          generatedAt: input.referenceDate.toISOString(),
          reused: true,
        },
        effectiveInput,
        definition.version >= 10 &&
          (definition.version < 15 ||
            payload.weeklyBlueprint?.slots.every((s) => s.weekday !== null) ===
              true),
        definition.version >= 12,
        stored.programmingQualityPolicy === 'GYM_CONTEXTUAL_P01',
        stored.executionSafetyPolicy === 'EXECUTABLE_V13',
        stored.generationContract === 'WEEKLY_SLOTS_V15' ? 15 : 14,
      );
      return Object.freeze({
        status: 'ALREADY_COMPLETED' as const,
        output,
        aiJobId: job.id,
        operationKey,
        storedResult: stored,
        reused: true as const,
        completion: null,
      });
    }
    if (job.status === AIJobStatus.FAILED) {
      if (
        definition.version >= 15 &&
        isRecoverableWorkoutV15Rejection(job.result, {
          userId: input.userId,
          operationKey,
          requestId: input.currentRequest?.requestId,
        })
      )
        throw new WorkoutPostGenerationValidationError({
          status: 'INVALID',
          issues: [
            {
              code: 'INVALID_PARAMETER',
              severity: 'ERROR',
              path: 'recovery',
              category: 'STRUCTURAL',
              reason: 'PERSISTED_V15_VALIDATION_REJECTION',
            },
          ],
        });
      throw new ServiceUnavailableException(
        'Operação idempotente do treino V2 já falhou',
      );
    }
    if (
      job.status === AIJobStatus.PROCESSING &&
      (!durable || (job.leaseExpiresAt && job.leaseExpiresAt > new Date()))
    )
      throw durable
        ? new DurableTextPendingError()
        : new ServiceUnavailableException(
            'Operação idempotente do treino V2 em andamento',
          );
    let response: Awaited<ReturnType<AIService['runTextJob']>> | undefined;
    const resolvedStrategy = prepared.strategy;
    if (!resolvedStrategy)
      throw new ServiceUnavailableException('Workout strategy unavailable');
    let initialOutput: WorkoutPlanV2 | undefined;
    let nativeRepairReference: GeneratedWorkoutPlanV2Candidate | null = null;
    let initialValidation: WorkoutPlanValidationResult | undefined;
    let repairAttempted = Boolean(
      durable?.initialValidated && durable.repairInput !== null,
    );
    let attemptedProviderCalls = 0;
    const metadata = (model: string): WorkoutPlanV2['generationMetadata'] => ({
      engineVersion: 2,
      promptVersionId: job.promptVersionId,
      aiJobId: job.id,
      operationKey,
      model,
      generatedAt: input.referenceDate.toISOString(),
      reused: false,
    });
    const parseGenerated = (text: string): GeneratedWorkoutPlanV2Candidate => {
      if (definition.version < 14) return this.parser.parse(text);
      if (!prepared.context || !prepared.strategy)
        throw new ServiceUnavailableException('Frozen V14 context missing');
      if (definition.version >= 15)
        return compileWorkoutWeeklyProgram(
          text,
          prepared.context,
          prepared.strategy,
          payload.weeklyBlueprint,
          payload.currentRequest.text,
          { circuitDosePolicy },
        );
      return compileWorkoutDraftV14(
        parseWorkoutDraftV14(text),
        prepared.context,
        prepared.strategy,
      );
    };
    try {
      response = await this.aiService.runTextJob(job.id, {
        pollWindowMs: continuation?.pollWindowMs,
        input: canonical,
        initialValidationIssues: () => initialValidation?.issues ?? [],
        executionContext: JSON.stringify({
          prepared,
          recognizedContext: effectiveInput.recognizedContext,
          previousPlan: effectiveInput.previousPlan ?? null,
          applicationInput: continuation?.applicationInput,
          ...(circuitDosePolicy ? { circuitDosePolicy } : {}),
          ...(definition.version >= 15 &&
          probe.newV15 &&
          input.currentRequest?.requestId &&
          this.promptActivation.isV12FallbackEnabled?.() === true
            ? {
                fallbackOrigin: {
                  revision: 'V15_FALLBACK_V1',
                  userId: input.userId,
                  operationKey,
                  requestId: input.currentRequest.requestId,
                } satisfies WorkoutV15FallbackOrigin,
              }
            : {}),
        }),
        jsonSchema:
          definition.version >= 15 &&
          prepared.context &&
          payload.weeklyBlueprint
            ? workoutWeeklyProgramSchema(
                payload.weeklyBlueprint,
                prepared.context,
                resolvedStrategy,
              )
            : workoutSchemaForAuthorizedEquipment(
                resolvedStrategy.authorizedEquipment,
                definition,
                resolvedStrategy,
              ),
        repairInput: (initial) => {
          try {
            const originalCandidate = parseGenerated(initial.outputText);
            initialOutput = this.finalize(
              originalCandidate,
              prepared,
              metadata(initial.model),
              effectiveInput,
              definition.version >= 10 &&
                (definition.version < 15 ||
                  payload.weeklyBlueprint?.slots.every(
                    (s) => s.weekday !== null,
                  ) === true),
              definition.version >= 12,
              true,
              definition.version >= 13,
              definition.version >= 15 ? 15 : 14,
            );
            initialValidation = initialOutput.validation;
            return null;
          } catch (error: unknown) {
            if (definition.version >= 14) {
              if (
                !(error instanceof WorkoutDraftCompilationError) &&
                !(error instanceof WorkoutPostGenerationValidationError)
              )
                throw error;
              initialValidation = error.validation;
              if (
                !(definition.version >= 15
                  ? weeklyProgramRepairAllowed(
                      error.validation.issues,
                      resolvedStrategy.modality === 'RUNNING' &&
                        prepared.context?.training.currentRunningDistanceKm
                          ?.status === 'CONFIRMED' &&
                        prepared.context.training.currentRunningDistanceKm
                          .value > 0,
                    )
                  : workoutDraftRepairAllowed(error.validation.issues))
              )
                throw error;
              repairAttempted = true;
              // modality.publicText carries no field: name it for the repair.
              const publicTextFindings =
                definition.version >= 15 &&
                error.validation.issues.some(
                  (i) => i.code === 'MODALITY_ACTIVITY_CONFLICT',
                )
                  ? weeklyProgramRunningTextFindings(
                      initial.outputText,
                      resolvedStrategy,
                    )
                  : [];
              return this.canonicalJson({
                ...payload,
                repair: {
                  originalDraft: initial.outputText,
                  ...(definition.version >= 15 &&
                  error.validation.issues.some(
                    (issue) => issue.reason === 'DOSE_EXCEEDS_AUTHORED_BUDGET',
                  )
                    ? {
                        phaseTimeCorrections: error.validation.issues.flatMap(
                          (issue) => {
                            const details = issue.details;
                            if (
                              issue.reason !== 'DOSE_EXCEEDS_AUTHORED_BUDGET' ||
                              typeof details?.observed !== 'number' ||
                              typeof details.maximum !== 'number'
                            )
                              return [];
                            return [
                              {
                                phase: issue.path,
                                removeAtLeastSeconds:
                                  details.observed - details.maximum,
                                phaseBudgetSeconds: details.maximum,
                                rounds: details.repetitions ?? 1,
                              },
                            ];
                          },
                        ),
                      }
                    : {}),
                  validationIssues: error.validation.issues,
                  ...(publicTextFindings.length ? { publicTextFindings } : {}),
                  immutableFields: [
                    'currentRequest',
                    'context',
                    'strategy',
                    'safetyPolicy',
                    'ownership',
                  ],
                  instruction:
                    `Correct only reported issues; return the complete V${definition.version} program. Preserve weeklyBlueprint, authorization and safety evidence; never change an unsafe proposal to PASS by relabeling.` +
                    (definition.version >= 15 &&
                    error.validation.issues.some(
                      (i) =>
                        isWeeklyVolumeReduction(i) ||
                        i.reason === 'CIRCUIT_SINGLE_ROUND_UNDERFILLED' ||
                        i.reason === 'TEXT_DOSE_LATERALITY_CONTRADICTION' ||
                        i.reason === 'CIRCUIT_DOSE_IS_PER_ROUND',
                    )
                      ? ` ${WEEKLY_VOLUME_REPAIR_GUIDANCE}`
                      : '') +
                    (definition.version >= 15 &&
                    error.validation.issues.some(
                      (i) => i.reason === 'DOSE_EXCEEDS_AUTHORED_BUDGET',
                    )
                      ? ` ${WEEKLY_TIME_BUDGET_REPAIR_GUIDANCE}`
                      : '') +
                    (definition.version >= 15 &&
                    error.validation.issues.some(
                      (i) => i.reason === 'PROGRESSION_PUBLIC_TEXT_INVALID',
                    )
                      ? ` ${WEEKLY_PROGRESSION_TEXT_REPAIR_GUIDANCE}`
                      : '') +
                    (publicTextFindings.length
                      ? ` ${WEEKLY_RUNNING_TEXT_REPAIR_GUIDANCE}`
                      : '') +
                    (definition.version >= 15 &&
                    error.validation.issues.some(
                      (i) => i.code === 'ENDURANCE_MODE_CONFLICT',
                    )
                      ? ` ${WEEKLY_ENDURANCE_MODE_REPAIR_GUIDANCE}`
                      : ''),
                },
              });
            }
            const originalCandidate = this.parser.parse(initial.outputText);
            if (!(error instanceof WorkoutPostGenerationValidationError))
              throw error;
            initialValidation = error.validation;
            const errors = error.validation.issues.filter(
              (issue) => issue.severity === 'ERROR',
            );
            nativeRepairReference = nativeExecutionRepairReference(
              originalCandidate,
              error.validation.issues,
            );
            const repairable: ReadonlySet<string> = new Set([
              'ENDURANCE_MODE_CONFLICT',
              'TIMED_DURATION_IMPOSSIBLE',
              'EMPTY_BLOCK',
              'DUPLICATE_KEY',
              'ACTIVITY_NAME_INVALID',
              'SUBSTITUTION_REFERENCE_INVALID',
              'WEEKDAY_REQUIRED',
              'WEEKDAY_UNAVAILABLE',
              'DUPLICATE_WEEKDAY',
              'UNAUTHORIZED_EQUIPMENT_REFERENCE',
              'UNAUTHORIZED_EXACT_LOAD',
              'UNAUTHORIZED_EXACT_PACE',
              'UNAUTHORIZED_EXACT_POWER',
              'UNAUTHORIZED_EXACT_HEART_RATE',
              'PUBLIC_IDENTITY_REQUIRED',
              'PUBLIC_IDENTITY_INCOMPLETE',
              'PUBLIC_REPETITIONS_REQUIRED',
              'WORK_STRUCTURE_INVALID',
              'SUBSTITUTION_FUNCTION_MISMATCH',
              'SESSION_DURATION_EXCEEDED',
              'SESSION_DURATION_UNCERTAIN',
              'SESSION_CONTENT_TOO_SHORT',
              'SESSION_CONTENT_TOO_LONG',
              'GYM_PRIMARY_WORK_MISSING',
              'GYM_PREPARATION_DOMINATES',
            ]);
            if (
              !errors.length ||
              (!nativeRepairReference &&
                !errors.every(
                  (issue) =>
                    repairable.has(issue.code) ||
                    (issue.code === 'INVALID_PARAMETER' &&
                      issue.category === 'STRUCTURAL' &&
                      [
                        'EXECUTION_UNIT_REPRESENTATION',
                        'REDUNDANT_NATIVE_EXECUTION',
                      ].includes(issue.reason ?? '')),
                ))
            )
              throw error;
            repairAttempted = true;
            return this.canonicalJson({
              ...payload,
              repair: {
                originalCandidate,
                ...(nativeRepairReference
                  ? { contract: NATIVE_EXECUTION_REPAIR }
                  : {}),
                validationIssues: error.validation.issues,
                immutableFields: [
                  'currentRequest',
                  'context',
                  'strategy',
                  'safetyPolicy',
                  'ownership',
                ],
                instruction: nativeRepairReference
                  ? 'For each reported native execution conflict, set only that activity prescription.execution to null. TIMED already owns its durationSeconds/workSeconds/rounds/recoverySeconds and ENDURANCE its durationMinutes. Preserve every other field exactly, including those native clocks, equipment, effort, metrics, activity keys and all other activities. Do not change a duration to match the conflicting redundant dose. Return the complete candidate; the backend checks this invariant and all original safety rules.'
                  : errors.some((issue) =>
                        [
                          'SESSION_DURATION_UNCERTAIN',
                          'SESSION_CONTENT_TOO_SHORT',
                          'SESSION_CONTENT_TOO_LONG',
                          'SESSION_DURATION_EXCEEDED',
                        ].includes(issue.code),
                      )
                    ? 'Repair the reported sessions within the original time budget. Include warmup, effort, rests, rounds and recovery. Use native timed doses where appropriate. Do not invent a pace or convert distance or repetitions to seconds. Keep modality, equipment, availability and safety constraints. Return the complete candidate for validation.'
                    : 'Correct only the reported issues. Preserve all resolved constraints. Return the complete candidate.',
              },
            });
          }
        },
      });
      const parsedCandidate = initialOutput
        ? null
        : parseGenerated(response.outputText);
      const repairReference =
        nativeRepairReference ??
        persistedNativeExecutionRepairReference(
          response.durableTextOperation?.repairInput ?? durable?.repairInput,
        );
      if (
        repairReference &&
        parsedCandidate &&
        !matchesNativeExecutionRepair(repairReference, parsedCandidate)
      )
        throw new WorkoutPostGenerationValidationError({
          status: 'INVALID',
          issues: [
            {
              code: 'INVALID_PARAMETER',
              severity: 'ERROR',
              category: 'PRESCRIPTION',
              path: 'repair',
              reason: 'NATIVE_EXECUTION_REPAIR_CHANGED_OTHER_FIELDS',
            },
          ],
        });
      const output =
        initialOutput ??
        this.finalize(
          parsedCandidate ?? parseGenerated(response.outputText),
          prepared,
          {
            engineVersion: 2,
            promptVersionId: job.promptVersionId,
            aiJobId: job.id,
            operationKey,
            model: response.model,
            generatedAt: input.referenceDate.toISOString(),
            reused: false,
          },
          effectiveInput,
          definition.version >= 10 &&
            (definition.version < 15 ||
              payload.weeklyBlueprint?.slots.every(
                (s) => s.weekday !== null,
              ) === true),
          definition.version >= 12,
          true,
          definition.version >= 13,
          definition.version >= 15 ? 15 : 14,
        );
      const storedResult: WorkoutPlanningStoredAIJobResult = Object.freeze({
        ...(definition.version >= 13
          ? { executionSafetyPolicy: 'EXECUTABLE_V13' }
          : {}),
        ...(definition.version >= 12
          ? { programmingQualityPolicy: 'GYM_CONTEXTUAL_P01' }
          : {}),
        // Existing readers/replay consume V2. Preserve the original V14 draft
        // separately; never reinterpret a historical stored candidate as V14.
        ...(definition.version >= 14
          ? {
              generationContract:
                definition.version >= 15
                  ? 'WEEKLY_SLOTS_V15'
                  : 'PLAN_DRAFT_V14',
              draftOutput: response.outputText,
            }
          : {}),
        candidateOutput:
          definition.version >= 14
            ? JSON.stringify(parseGenerated(response.outputText))
            : response.outputText,
        model: response.model,
        ...(response.durableTextOperation
          ? {
              durableTextOperation: JSON.parse(
                JSON.stringify(response.durableTextOperation),
              ) as Prisma.InputJsonObject,
            }
          : {}),
        executionAudit: {
          providerCalls:
            response.providerCalls ??
            response.providerAttempts?.length ??
            (repairAttempted ? 2 : 1),
          repairAttempted,
          initialValidation: initialValidation
            ? {
                status: initialValidation.status,
                issues: initialValidation.issues.map((issue) => ({ ...issue })),
              }
            : null,
          finalValidation: {
            status: output.validation.status,
            issues: output.validation.issues.map((issue) => ({ ...issue })),
          },
          attempts: (response.providerAttempts ?? [response]).map(
            (attempt) => ({
              responseId: attempt.responseId,
              model: attempt.model,
              promptTokens: attempt.promptTokens,
              completionTokens: attempt.completionTokens,
              totalTokens: attempt.totalTokens,
            }),
          ),
        },
      });
      return Object.freeze({
        status: 'PENDING_COMPLETION' as const,
        output,
        aiJobId: job.id,
        operationKey,
        storedResult,
        reused: false as const,
        completion: Object.freeze({
          userId: input.userId,
          aiJobId: job.id,
          jobType: AIJobType.WORKOUT,
          response,
          result: storedResult,
        }),
      });
    } catch (caught: unknown) {
      let error: unknown = caught;
      if (
        error instanceof DurableTextPendingError &&
        continuation?.applicationInput.generationInput.currentRequest?.requestId
      ) {
        // Recovery also enqueues from the durable ledger after an interrupted publish.
        await this.aiService
          .enqueueWorkoutCompletion(job.id)
          .catch(() => undefined);
      }
      // Losing the atomic claim does not authorize failing another worker's job.
      if (
        error instanceof ConflictException ||
        error instanceof DurableTextPendingError
      )
        throw error;
      if (error instanceof AITextOperationError) {
        response = error.response;
        attemptedProviderCalls = error.providerCalls;
        error = error.operationCause;
      }
      this.logger.warn({
        event: 'WORKOUT_GENERATION_REJECTED',
        stage:
          error instanceof WorkoutPostGenerationValidationError ||
          error instanceof WorkoutDraftCompilationError
            ? 'VALIDATION'
            : 'GENERATION',
        aiJobId: job.id,
        requestId: input.currentRequest?.requestId ?? null,
        promptVersion: definition.version,
        schemaVersion: 2,
        modality: resolvedStrategy.modality,
        repairAttempted,
        providerCalls: response?.providerCalls ?? attemptedProviderCalls,
        persisted: false,
        issues:
          error instanceof WorkoutPostGenerationValidationError ||
          error instanceof WorkoutDraftCompilationError
            ? error.validation.issues.map(
                ({ code, path, category, reason }) => ({
                  code,
                  path: path.replace(/[^a-zA-Z0-9_.[\]-]/gu, '_').slice(0, 160),
                  category,
                  reason,
                }),
              )
            : [],
      });
      if (
        response &&
        (error instanceof WorkoutPostGenerationValidationError ||
          error instanceof WorkoutDraftCompilationError)
      ) {
        await this.aiService.failJob(job.id, error, response, undefined, {
          candidateOutput: response.outputText,
          model: response.model,
          rejection: {
            stage: 'POST_GENERATION_VALIDATION',
            issues: error.validation.issues.map((issue) => ({ ...issue })),
          },
          executionAudit: {
            repairAttempted,
            providerCalls:
              response.providerCalls ??
              response.providerAttempts?.length ??
              (repairAttempted ? 2 : 1),
            initialValidation: initialValidation
              ? {
                  status: initialValidation.status,
                  issues: initialValidation.issues.map((issue) => ({
                    ...issue,
                  })),
                }
              : null,
          },
        });
      } else {
        await this.aiService.failJob(job.id, error, response, undefined, {
          executionAudit: {
            providerCalls:
              attemptedProviderCalls || response?.providerCalls || 1,
            repairAttempted,
            finalOutcome: 'FAILED',
            initialValidation: initialValidation
              ? {
                  status: initialValidation.status,
                  issues: initialValidation.issues.map((issue) => ({
                    ...issue,
                  })),
                }
              : null,
          },
        });
      }
      throw error;
    }
  }

  private finalize(
    candidate: GeneratedWorkoutPlanV2Candidate,
    prepared: PreparedWorkoutPlanningV2,
    generationMetadata: WorkoutPlanV2['generationMetadata'],
    input: GenerateWorkoutPlanV2Input,
    requireWeekdays = false,
    requireTypedExecution = false,
    evaluateProgrammingQuality = false,
    evaluateExecutionSafety = false,
    semanticRevision = 14,
  ): WorkoutPlanV2 {
    if (!prepared.context || !prepared.strategy || !prepared.readiness)
      throw new BadGatewayException('Contexto de treino V2 ausente');
    if (
      input.previousPlan &&
      input.recognizedContext?.mutation?.kind === 'EXERCISE_SUBSTITUTION' &&
      input.recognizedContext.mutation.sourceActivityKey
    )
      candidate = applyWorkoutTargetedMutation(
        candidate,
        input.previousPlan,
        input.recognizedContext.mutation.sourceActivityKey,
      );
    candidate = canonicalizeWorkoutTimedDurations(candidate);
    if (requireTypedExecution)
      candidate = reconcileWorkoutPrescriptions(candidate);
    const validation = this.validator.validate(
      candidate,
      prepared.context,
      prepared.strategy,
      requireWeekdays &&
        input.recognizedContext?.mutation?.kind !== 'EXERCISE_SUBSTITUTION',
      requireWeekdays,
      requireTypedExecution,
      // New V12 generations enforce the existing primary-work instruction.
      // Stored-plan readers and V9/V10/V11 retain their validation contract.
      evaluateProgrammingQuality &&
        requireTypedExecution &&
        input.recognizedContext?.mutation?.kind !== 'EXERCISE_SUBSTITUTION',
      evaluateExecutionSafety,
      semanticRevision,
    );
    if (this.audit)
      void this.audit
        .record({
          userId: input.userId,
          action: 'WORKOUT_MODALITY_VALIDATED',
          entityType: 'AI_JOB',
          entityId: generationMetadata.aiJobId,
          metadata: {
            requestedWorkoutModality:
              prepared.context.modalityResolution?.modality ?? null,
            resolvedWorkoutModality: prepared.strategy.modality,
            modalityResolutionSource:
              prepared.context.modalityResolution?.source ?? 'PROFILE_FALLBACK',
            modalityConfidence:
              prepared.context.modalityResolution?.confidence ??
              (prepared.context.modality.status === 'CONFIRMED'
                ? 'HIGH'
                : 'LOW'),
            modalityValidationOutcome: validation.status,
            modalityViolationCode:
              validation.issues.find(
                (issue) =>
                  issue.code === 'MODALITY_ACTIVITY_CONFLICT' ||
                  issue.code === 'MODALITY_MISMATCH',
              )?.code ?? null,
          },
        })
        .catch(() => undefined);
    if (this.safety.evaluateAfterGeneration(validation).outcome === 'BLOCKED')
      throw new WorkoutPostGenerationValidationError(validation);
    const reference = prepared.context.previousPlan
      ? `workout-plan-v2:${createHash('sha256').update(this.canonicalJson(prepared.context.previousPlan)).digest('hex')}`
      : null;
    return freezeWorkoutPlanV2({
      schemaVersion: 2,
      artifactType: candidate.artifactType,
      modality: candidate.modality,
      objective: candidate.objective,
      secondaryObjectives: Object.freeze([
        ...(candidate.secondaryObjectives ??
          prepared.strategy.secondaryObjectives),
      ]),
      lifecycleReason: prepared.context.lifecyclePurpose,
      replacesPlanReference: reference,
      title: candidate.title,
      referenceDate: prepared.context.referenceDate,
      strategy: prepared.strategy,
      sessions: candidate.sessions,
      progression: candidate.progression,
      substitutions: candidate.substitutions,
      adaptationRules: candidate.adaptationRules,
      appliedConstraints: prepared.strategy.appliedConstraints,
      personalizationFactors: prepared.strategy.personalizationFactors,
      safetyFlags: Object.freeze([
        ...new Set([
          ...prepared.readiness.safetyFlags,
          ...candidate.safetyFlags,
        ]),
      ]),
      generationMetadata,
      validation,
    });
  }
  private stored(
    value: Prisma.JsonValue | null,
  ): WorkoutPlanningStoredAIJobResult | null {
    if (
      !this.isRecord(value) ||
      typeof value.candidateOutput !== 'string' ||
      typeof value.model !== 'string'
    )
      return null;
    return Object.freeze({
      ...value,
      candidateOutput: value.candidateOutput,
      model: value.model,
      ...(value.executionSafetyPolicy === 'EXECUTABLE_V13'
        ? { executionSafetyPolicy: 'EXECUTABLE_V13' }
        : {}),
      ...(value.programmingQualityPolicy === 'GYM_CONTEXTUAL_P01'
        ? { programmingQualityPolicy: 'GYM_CONTEXTUAL_P01' }
        : {}),
    });
  }
  private frozenCopy<T>(value: T): T {
    const copy = structuredClone(value);
    const freeze = (nested: unknown): void => {
      if (typeof nested !== 'object' || nested === null) return;
      for (const child of Object.values(nested)) freeze(child);
      Object.freeze(nested);
    };
    freeze(copy);
    return copy;
  }
  private canonicalJson(value: unknown): string {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    )
      return JSON.stringify(value);
    if (typeof value === 'number') {
      if (!Number.isFinite(value))
        throw new BadRequestException('Número inválido no contexto de treino');
      return JSON.stringify(value);
    }
    if (Array.isArray(value))
      return `[${value.map((item) => this.canonicalJson(item)).join(',')}]`;
    if (this.isRecord(value))
      return `{${Object.keys(value)
        .sort()
        .map(
          (key) => `${JSON.stringify(key)}:${this.canonicalJson(value[key])}`,
        )
        .join(',')}}`;
    throw new BadRequestException(
      'Valor não serializável no contexto de treino',
    );
  }
  private isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
