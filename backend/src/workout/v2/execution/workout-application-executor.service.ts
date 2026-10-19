import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { WorkoutWeekday } from '@prisma/client';
import { WorkoutPlanningEngineV2Service } from '../workout-planning-engine-v2.service';
import { WorkoutPlanV2PersistenceService } from '../persistence/workout-plan-v2-persistence.service';
import type {
  WorkoutApplicationExecutionInputV2,
  WorkoutApplicationExecutionResultV2,
  WorkoutApplicationPreflightResultV2,
} from './workout-application-execution.contract';
import type { WorkoutPlanningValue } from '../workout-planning-context.contract';
import type { PreparedWorkoutPlanningV2 } from '../workout-planning-generation.contract';
import { isRetryableWorkoutPersistenceError } from '../persistence/workout-persistence-retry.policy';
import { DurableTextPendingError } from '../../../ai/durable-text-operation.contract';
import { WorkoutWeeklyFactsRequiredError } from '../workout-weekly-program.contract';

@Injectable()
export class WorkoutApplicationExecutorService {
  private readonly logger = new Logger(WorkoutApplicationExecutorService.name);
  constructor(
    private readonly engine: WorkoutPlanningEngineV2Service,
    private readonly persistence: WorkoutPlanV2PersistenceService,
  ) {}

  preflight(
    generationInput: WorkoutApplicationExecutionInputV2['generationInput'],
  ): WorkoutApplicationPreflightResultV2 {
    const prepared = this.engine.prepare(generationInput);
    const result = this.preflightDecision(prepared);
    this.logger.log(
      `Workout preflight: ${JSON.stringify({
        requestId: generationInput.currentRequest?.requestId ?? null,
        stage: 'PREFLIGHT',
        workoutPreflightKind: result.kind,
        workoutResolutionReason: prepared.resolution.reason,
        workoutReadinessStatus: prepared.readiness?.status ?? null,
        workoutMissingFields: prepared.readiness?.missingFields ?? [],
        workoutConfirmationRequiredFields:
          prepared.readiness?.confirmationRequiredFields ?? [],
        workoutSafetyOutcome: prepared.safety?.outcome ?? null,
        workoutSafetyReasonCodes: prepared.safety?.reasonCodes ?? [],
        resolvedWorkoutModality:
          prepared.strategy?.modality ?? prepared.resolution.modality ?? null,
      })}`,
    );
    return result;
  }

  private preflightDecision(
    prepared: PreparedWorkoutPlanningV2,
  ): WorkoutApplicationPreflightResultV2 {
    if (!prepared.context || !prepared.strategy || !prepared.safety) {
      return Object.freeze({
        kind: 'CLARIFICATION' as const,
        resolutionReason: prepared.resolution.reason,
        readiness: prepared.readiness,
        missingFields: Object.freeze([]),
        confirmationRequiredFields: Object.freeze([]),
        safetyFlags: Object.freeze([]),
        aiJobCompleted: false as const,
      });
    }
    const readinessOnlyBlocked =
      prepared.safety.outcome === 'BLOCKED' &&
      prepared.safety.reasonCodes.length === 1 &&
      prepared.safety.reasonCodes[0] === 'READINESS_BLOCKED';
    if (
      prepared.safety.outcome === 'REQUIRES_CONFIRMATION' ||
      prepared.readiness?.status === 'REQUIRES_CONFIRMATION' ||
      (readinessOnlyBlocked &&
        (prepared.readiness?.missingFields.length ?? 0) > 0)
    ) {
      return Object.freeze({
        kind: 'CLARIFICATION' as const,
        resolutionReason: prepared.resolution.reason,
        readiness: prepared.readiness,
        missingFields: prepared.readiness?.missingFields ?? Object.freeze([]),
        confirmationRequiredFields:
          prepared.readiness?.confirmationRequiredFields ?? Object.freeze([]),
        safetyFlags: prepared.readiness?.safetyFlags ?? Object.freeze([]),
        aiJobCompleted: false as const,
      });
    }
    if (
      prepared.safety.outcome === 'BLOCKED' ||
      prepared.safety.outcome === 'PROFESSIONAL_REVIEW_RECOMMENDED'
    ) {
      return Object.freeze({
        kind: 'BLOCKED' as const,
        safetyOutcome: prepared.safety.outcome,
        reasonCodes: prepared.safety.reasonCodes,
        safetyFlags: prepared.readiness?.safetyFlags ?? Object.freeze([]),
        aiJobCompleted: false as const,
      });
    }

    return Object.freeze({ kind: 'READY' as const, prepared });
  }

  async execute(
    input: WorkoutApplicationExecutionInputV2,
    options: { readonly pollWindowMs?: number } = {},
  ): Promise<WorkoutApplicationExecutionResultV2> {
    if (input.ownership.userId !== input.generationInput.userId) {
      throw new ConflictException(
        'Ownership da execução de treino V2 inconsistente',
      );
    }
    const preflight = this.preflight(input.generationInput);
    if (preflight.kind !== 'READY') return preflight;
    const prepared = preflight.prepared;
    let generation: Awaited<
      ReturnType<WorkoutPlanningEngineV2Service['generateCandidate']>
    >;
    try {
      generation = await this.engine.generateCandidate(
        input.generationInput,
        prepared,
        { applicationInput: input, pollWindowMs: options.pollWindowMs },
      );
    } catch (error: unknown) {
      if (!(error instanceof WorkoutWeeklyFactsRequiredError)) throw error;
      // Raised before any AIJob/quota reservation: ask, never a generic failure.
      this.logger.warn(
        `Workout weekly facts required: ${JSON.stringify({
          requestId: input.generationInput.currentRequest?.requestId ?? null,
          missingFields: error.missingFields,
        })}`,
      );
      return Object.freeze({
        kind: 'CLARIFICATION' as const,
        resolutionReason: error.message,
        readiness: prepared.readiness ?? null,
        missingFields: Object.freeze([...error.missingFields]),
        confirmationRequiredFields: Object.freeze([]),
        safetyFlags: prepared.readiness?.safetyFlags ?? Object.freeze([]),
        aiJobCompleted: false as const,
      });
    }
    const persisted = await this.persistence
      .persist({
        expectedActivePlanId:
          input.generationInput.recognizedContext?.mutation?.sourcePlanId,
        preservedCalendar:
          input.generationInput.recognizedContext?.mutation?.sourceCalendar,
        generation,
        ownership: input.ownership,
        executionContext: input.executionContext,
        calendarWeekdays:
          generation.output.sessions.length > 0 &&
          generation.output.sessions.every((session) => session.weekday)
            ? generation.output.sessions
                .map((session) => session.weekday)
                .filter((day): day is WorkoutWeekday => day !== undefined)
            : this.calendarWeekdays(
                prepared.context?.training?.availableTrainingDays ??
                  this.snapshotTrainingDays(input),
              ),
      })
      .catch(async (error: unknown) => {
        if (isRetryableWorkoutPersistenceError(error)) {
          await this.engine.deferCandidatePersistence(generation);
          // Interactive requests suppress failure; background requests consume
          // the existing bounded Outbox retry budget instead of polling deferral.
          if (options.pollWindowMs === undefined)
            throw new DurableTextPendingError();
          throw error;
        }
        await this.engine.failCandidate(generation, error);
        throw error;
      });
    return Object.freeze({
      kind: 'PLAN' as const,
      aggregateId: persisted.aggregate.id,
      artifactType: persisted.aggregate.document.artifactType,
      document: persisted.aggregate.document,
      projection: persisted.aggregate,
      persistence: persisted.persistence,
      aiJobCompleted: true as const,
    });
  }

  private calendarWeekdays(
    datum: WorkoutPlanningValue<readonly string[]>,
  ): readonly WorkoutWeekday[] | undefined {
    if (datum.status === 'NOT_SET' || datum.status !== 'CONFIRMED')
      return undefined;
    const valid = new Set<string>(Object.values(WorkoutWeekday));
    const weekdays = datum.value.filter((value): value is WorkoutWeekday =>
      valid.has(value),
    );
    if (
      weekdays.length !== datum.value.length ||
      new Set(weekdays).size !== weekdays.length
    ) {
      return undefined;
    }
    return Object.freeze([...weekdays]);
  }

  private snapshotTrainingDays(
    input: WorkoutApplicationExecutionInputV2,
  ): WorkoutPlanningValue<readonly string[]> {
    const datum = input.generationInput.snapshot?.routine.availableTrainingDays;
    return datum && 'value' in datum && datum.status === 'KNOWN'
      ? Object.freeze({
          status: 'CONFIRMED' as const,
          value: Object.freeze([...datum.value]),
        })
      : Object.freeze({ status: 'NOT_SET' as const });
  }
}
