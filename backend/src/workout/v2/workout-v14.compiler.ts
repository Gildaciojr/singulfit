import { BadGatewayException } from '@nestjs/common';
import type {
  GeneratedWorkoutPlanV2Candidate,
  WorkoutActivityV2,
  WorkoutBlockV2,
  WorkoutPlanValidationIssue,
  WorkoutProgressionRule,
} from './workout-plan-v2.contract';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type { WorkoutPlanningStrategy } from './workout-planning-strategy.contract';
import type {
  WorkoutDraftActivityV14,
  WorkoutPlanDraftV14,
  WorkoutProgressionV14,
} from './workout-v14.contract';
import { draftSchemaIssue } from './workout-v14.schema';
import { workoutExecutableProgrammingIssues } from './workout-executable-programming.policy';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { projectWorkoutProgression } from './workout-public-projection';
import { workoutDraftKnownSeconds } from './workout-draft-timing.policy';

/** New operations only: a confirmed running target is already relevant context.
 * Keep the physical goal and raw facts; do not claim this inference was declared.
 * Called after historical key lookup, so V9-V13 identities never change.
 */
export function workoutDraftContextV14(
  context: WorkoutPlanningContext,
  hasExplicitObjective: boolean,
): WorkoutPlanningContext {
  if (
    hasExplicitObjective ||
    context.modality.status === 'NOT_SET' ||
    context.modality.value !== 'RUNNING' ||
    context.training.targetDistanceKm.status !== 'CONFIRMED'
  )
    return context;
  return {
    ...context,
    training: {
      ...context.training,
      objective: { status: 'INFERRED', value: 'COMPLETE_DISTANCE' },
    },
    resolvedFacts: {
      ...context.resolvedFacts,
      V14_RUNNING_TARGET_OBJECTIVE: {
        value: 'COMPLETE_DISTANCE',
        source: 'SAFE_INFERENCE',
        status: 'INFERRED',
        confidence: 'HIGH',
      },
    },
  };
}

export class WorkoutDraftCompilationError extends BadGatewayException {
  readonly validation: {
    status: 'INVALID';
    issues: readonly WorkoutPlanValidationIssue[];
  };
  constructor(issues: readonly WorkoutPlanValidationIssue[]) {
    super('Workout V14 draft rejected');
    this.validation = { status: 'INVALID', issues };
  }
}

export function parseWorkoutDraftV14(text: string): WorkoutPlanDraftV14 {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const reason = draftSchemaIssue(value);
  if (reason)
    throw new WorkoutDraftCompilationError([
      {
        code: 'INVALID_PARAMETER',
        severity: 'ERROR',
        path: reason.split(':')[0],
        category: 'STRUCTURAL',
        reason: reason.split(':')[1],
      },
    ]);
  return value as WorkoutPlanDraftV14;
}

/** Pure compiler: no I/O, provider calls, persistence, profile mutation or dose repair. */
export function compileWorkoutDraftV14(
  draft: WorkoutPlanDraftV14,
  context: WorkoutPlanningContext,
  strategy: WorkoutPlanningStrategy,
  semanticRevision = 14,
): GeneratedWorkoutPlanV2Candidate {
  // Also validate typed callers: the compiler is an admission boundary.
  const schemaIssue = draftSchemaIssue(draft);
  if (schemaIssue)
    throw new WorkoutDraftCompilationError([
      {
        code: 'INVALID_PARAMETER',
        severity: 'ERROR',
        path: schemaIssue.split(':')[0],
        category: 'STRUCTURAL',
        reason: schemaIssue.split(':')[1],
      },
    ]);
  const issues: WorkoutPlanValidationIssue[] = [];
  const progression: WorkoutProgressionRule[] = [];
  const changedMetrics = new Set<string>();
  const changedScopes = new Set<string>();
  const add = (
    path: string,
    reason: string,
    category: WorkoutPlanValidationIssue['category'] = 'STRUCTURAL',
    code: WorkoutPlanValidationIssue['code'] = 'INVALID_PARAMETER',
    details?: WorkoutPlanValidationIssue['details'],
  ) =>
    issues.push({
      path,
      reason,
      category,
      code,
      severity: 'ERROR',
      ...(details ? { details } : {}),
    });
  if (draft.modality !== strategy.modality)
    add('modality', 'CONTEXT_MISMATCH', 'SAFETY', 'MODALITY_MISMATCH');
  if (
    strategy.objective.status !== 'NOT_SET' &&
    draft.objective !== strategy.objective.value
  )
    add('objective', 'CONTEXT_MISMATCH', 'STRUCTURAL', 'OBJECTIVE_MISMATCH');
  const substitutionKey =
    context.mutation?.kind === 'EXERCISE_SUBSTITUTION'
      ? context.mutation.sourceActivityKey
      : null;
  const substitutionActivities = draft.sessions.flatMap((s) =>
    s.blocks.flatMap((b) => b.activities),
  );
  const original = substitutionKey
    ? context.previousPlan?.sessionDetails
        ?.flatMap((s) => s.blocks.flatMap((b) => b.activities))
        .filter((a) => a.activityKey === substitutionKey)
    : undefined;
  if (
    substitutionKey &&
    (substitutionActivities.length !== 1 || original?.length !== 1)
  )
    add(
      'sessions',
      'SUBSTITUTION_TARGET_MUST_EXIST_AND_HAVE_ONE_PROPOSAL',
      'STRUCTURAL',
      'SUBSTITUTION_REFERENCE_INVALID',
    );
  if (!substitutionKey && draft.sessions.length !== strategy.sessionCount)
    add(
      'sessions',
      'EXPECTED_SESSION_COUNT',
      'STRUCTURAL',
      'SESSION_COUNT_MISMATCH',
    );
  const weighted = (
    blocks: WorkoutPlanDraftV14['sessions'][number]['blocks'],
  ) =>
    blocks.flatMap((b) => {
      const c = b.clock;
      const repeats =
        c.format === 'ROUNDS' ||
        c.format === 'INTERVAL' ||
        c.format === 'FOR_TIME'
          ? c.rounds
          : c.format === 'EMOM'
            ? c.cycles
            : 1;
      return Array.from({ length: repeats }, () => b.activities).flat();
    });
  const quantity = (
    a: WorkoutDraftActivityV14,
    metric: WorkoutProgressionV14['metric'],
  ): number => {
    if (metric === 'SETS') return a.kind === 'RESISTANCE' ? a.sets : 0;
    if (metric === 'REPETITIONS')
      return a.kind === 'RESISTANCE' && a.dose.unit === 'COUNT'
        ? a.sets * a.dose.minimum * (a.dose.laterality === 'PER_SIDE' ? 2 : 1)
        : 0;
    return a.kind === 'RESISTANCE'
      ? a.dose.unit === 'SECONDS'
        ? a.sets * a.dose.minimum * (a.dose.laterality === 'PER_SIDE' ? 2 : 1)
        : 0
      : a.seconds;
  };
  const attachProgression = (
    rules: readonly WorkoutProgressionV14[],
    scope: string,
    activities: readonly WorkoutDraftActivityV14[],
    cycles = 1,
    publicScope = 'na semana',
    scopeKind: 'WEEK' | 'SESSION' | 'EXERCISE' = 'WEEK',
  ) => {
    if (rules.filter((r) => r.change !== 0).length > 1)
      add(
        `${scope}.progression`,
        'SIMULTANEOUS_PROGRESSIONS',
        'SAFETY',
        'AGGRESSIVE_PROGRESSION',
      );
    for (const [i, rule] of rules.entries()) {
      if (rule.change !== 0) {
        changedMetrics.add(rule.metric);
        changedScopes.add(scopeKind);
      }
      const base =
        activities.reduce(
          (sum, activity) => sum + quantity(activity, rule.metric),
          0,
        ) * cycles;
      const percent = base > 0 ? (Math.abs(rule.change) / base) * 100 : 0;
      const path = `${scope}.progression[${i}]`;
      if (
        (rule.metric !== 'WORK_SECONDS' &&
          !Number.isSafeInteger(rule.change)) ||
        (rule.state === 'PROGRESS' && rule.change <= 0) ||
        (['MAINTAIN', 'REASSESS'].includes(rule.state) && rule.change !== 0) ||
        (['REGRESS', 'DELOAD'].includes(rule.state) && rule.change >= 0) ||
        (rule.change !== 0 && base === 0)
      )
        add(
          path,
          'PROGRESSION_BASE_OR_DIRECTION_INVALID',
          'SAFETY',
          'AGGRESSIVE_PROGRESSION',
          {
            observed: percent,
            maximum: strategy.progressionPolicy.maximumWeeklyIncreasePercent,
            base,
            maximumChange:
              (base * strategy.progressionPolicy.maximumWeeklyIncreasePercent) /
              100,
            unit: 'PERCENT',
          },
        );
      // Scope is attached structurally, never inferred from natural language.
      if (
        rule.state === 'PROGRESS' &&
        percent > strategy.progressionPolicy.maximumWeeklyIncreasePercent
      )
        add(
          path,
          'SCOPED_INCREASE_EXCEEDS_CAP',
          'SAFETY',
          'AGGRESSIVE_PROGRESSION',
          {
            observed: percent,
            maximum: strategy.progressionPolicy.maximumWeeklyIncreasePercent,
            base,
            maximumChange:
              (base * strategy.progressionPolicy.maximumWeeklyIncreasePercent) /
              100,
            unit: 'PERCENT',
          },
        );
      if (base + rule.change < 0)
        add(
          path,
          'PROGRESSION_NEGATIVE_RESULT',
          'SAFETY',
          'AGGRESSIVE_PROGRESSION',
        );
      const metricName =
        rule.metric === 'SETS'
          ? 'séries'
          : rule.metric === 'REPETITIONS'
            ? 'repetições'
            : 'segundos de trabalho';
      const action =
        rule.change === 0
          ? `Mantenha o volume de ${metricName} ${publicScope} e reavalie após recuperação adequada`
          : `${rule.change > 0 ? 'Acrescente' : 'Reduza'} ${Math.abs(rule.change)} ${metricName} ${publicScope} (base atual ${base}) somente após tolerância e recuperação adequadas`;
      const compiledRule: WorkoutProgressionRule = {
        ruleKey: `p_${progression.length + 1}`,
        state: rule.state,
        conditionCode: rule.condition,
        actionCode: action,
        maximumChangePercent: percent,
      };
      if (projectWorkoutProgression(compiledRule, strategy) === null)
        add(path, 'PROGRESSION_PUBLIC_TEXT_INVALID', 'STRUCTURAL');
      progression.push(compiledRule);
    }
  };
  const sessions = draft.sessions.map((session, si) => {
    const sessionKey = `s_${si + 1}`;
    const blocks: WorkoutBlockV2[] = session.blocks.map((block, bi) => {
      const blockKey = `${sessionKey}_b_${bi + 1}`;
      const clock = block.clock;
      const cycles =
        clock.format === 'ROUNDS' ||
        clock.format === 'INTERVAL' ||
        clock.format === 'FOR_TIME'
          ? clock.rounds
          : clock.format === 'EMOM'
            ? clock.cycles
            : 1;
      const uncertain = block.activities.some(
        (a) => a.kind === 'RESISTANCE' && a.dose.unit !== 'SECONDS',
      );
      const naturalSeconds = workoutDraftKnownSeconds(block.activities);
      const intervalWorkSeconds =
        block.activities.length === 1 && block.activities[0].kind === 'TIMED'
          ? block.activities[0].seconds
          : 0;
      if (clock.format === 'SEQUENTIAL' || clock.format === 'ROUNDS') {
        if (!uncertain && clock.allocationSeconds !== null)
          add(
            `${blockKey}.clock.allocationSeconds`,
            'REDUNDANT_CLOCK_USE_NULL_FOR_EXACT_DOSES',
          );
        if (uncertain && clock.allocationSeconds === null)
          add(
            `${blockKey}.clock.allocationSeconds`,
            'COUNT_OR_DISTANCE_REQUIRES_EXPLICIT_ALLOCATION',
          );
      }
      const seconds =
        clock.format === 'SEQUENTIAL' || clock.format === 'ROUNDS'
          ? (clock.allocationSeconds ?? naturalSeconds * cycles)
          : clock.format === 'AMRAP' || clock.format === 'FOR_TIME'
            ? clock.capSeconds
            : clock.format === 'EMOM'
              ? clock.cycles * block.activities.length * 60
              : clock.rounds * (intervalWorkSeconds + clock.recoverySeconds);
      let knownMinimumSeconds = 0;
      const activities: WorkoutActivityV2[] = block.activities.map(
        (activity, ai) => {
          const activityKey =
            substitutionKey && si === 0 && bi === 0 && ai === 0
              ? substitutionKey
              : `${blockKey}_a_${ai + 1}`;
          const path = `sessions[${si}].blocks[${bi}].activities[${ai}]`;
          attachProgression(
            activity.progression,
            activityKey,
            [activity],
            cycles,
            `no exercício ${ai + 1} da sessão ${si + 1}`,
            'EXERCISE',
          );
          const base = {
            activityKey,
            name: activity.name,
            source: 'MODEL_GENERATED' as const,
            movementPattern: activity.movementPattern,
            publicIdentity: activity.publicIdentity,
            equipment: activity.equipment,
            instruction:
              activity.kind === 'MOBILITY'
                ? `${activity.instruction} Intensidade ${activity.intensity === 'LIGHT' ? 'leve' : activity.intensity === 'MODERATE' ? 'moderada' : 'alta'}.`
                : activity.instruction,
            alerts: activity.alerts,
            appliedConstraintCodes: strategy.appliedConstraints.map(
              (c) => c.code,
            ),
          };
          if (
            (context.safetySignals.length > 0 ||
              context.movementConstraints.length > 0) &&
            (activity.intensity !== 'LIGHT' ||
              (activity.effort?.kind === 'RPE' && activity.effort.value > 5) ||
              (activity.effort?.kind === 'RIR' && activity.effort.value < 4))
          )
            add(
              path,
              'LIMITED_CONTEXT_EFFORT_EXCEEDS_ENVELOPE',
              'SAFETY',
              'INTENSITY_EXCESSIVE',
            );
          if (
            strategy.experience.status !== 'NOT_SET' &&
            strategy.experience.value === 'BEGINNER' &&
            (activity.intensity === 'HIGH' ||
              (activity.effort?.kind === 'RPE' && activity.effort.value > 8) ||
              (activity.effort?.kind === 'RIR' && activity.effort.value < 2))
          )
            add(
              path,
              'BEGINNER_EFFORT_EXCEEDS_ENVELOPE',
              'SAFETY',
              'INTENSITY_EXCESSIVE',
            );
          for (const item of activity.equipment)
            if (!strategy.authorizedEquipment.includes(item))
              add(
                `${path}.equipment`,
                'EQUIPMENT_NOT_CONFIRMED',
                'EVIDENCE',
                'EQUIPMENT_UNAVAILABLE',
              );
          if (
            clock.format !== 'SEQUENTIAL' &&
            activity.kind === 'RESISTANCE' &&
            activity.sets !== 1
          )
            add(`${path}.sets`, 'CIRCUIT_DOSE_IS_PER_ROUND');
          if (activity.kind === 'RESISTANCE') {
            const d = activity.dose;
            if (
              d.maximum < d.minimum ||
              (d.unit === 'COUNT' &&
                (!Number.isSafeInteger(d.minimum) ||
                  !Number.isSafeInteger(d.maximum))) ||
              (d.unit === 'METERS' && activity.movementPattern !== 'CARRY')
            )
              add(`${path}.dose`, 'DOSE_UNIT_OR_RANGE_INVALID', 'PRESCRIPTION');
            if (d.unit === 'SECONDS')
              knownMinimumSeconds +=
                activity.sets *
                d.maximum *
                (d.laterality === 'PER_SIDE' ? 2 : 1);
            knownMinimumSeconds +=
              Math.max(0, activity.sets - 1) * activity.restSeconds;
            const load = activity.load;
            if (
              load?.kind === 'LOAD_KG' &&
              !(context.metricEvidence ?? []).some(
                (e) =>
                  e.id === load.referenceId &&
                  e.kind === 'LOAD_KG' &&
                  e.value > 0,
              )
            )
              add(
                `${path}.load`,
                'CONFIRMED_LOAD_REFERENCE_REQUIRED',
                'EVIDENCE',
                'UNAUTHORIZED_EXACT_LOAD',
              );
            if (
              load?.kind === 'PERCENT_1RM' &&
              !(context.metricEvidence ?? []).some(
                (e) =>
                  e.id === load.referenceId &&
                  e.kind === 'ONE_REP_MAX_KG' &&
                  e.value > 0,
              )
            )
              add(
                `${path}.load`,
                'ONE_RM_REFERENCE_REQUIRED',
                'EVIDENCE',
                'UNAUTHORIZED_EXACT_LOAD',
              );
            const unit =
              d.unit === 'COUNT'
                ? 'repetições'
                : d.unit === 'SECONDS'
                  ? 'segundos'
                  : 'm';
            return {
              ...base,
              kind: 'STRENGTH',
              sets: activity.sets,
              repetitions: `${d.minimum}${d.maximum !== d.minimum ? ` a ${d.maximum}` : ''} ${unit}${d.laterality === 'PER_SIDE' ? ' por lado' : d.laterality === 'ALTERNATING' ? ' alternadas' : ''}`,
              restSeconds: activity.restSeconds,
              intensity: activity.intensity,
              prescription: {
                execution: {
                  kind: d.unit,
                  minimum: d.minimum,
                  maximum: d.maximum,
                  perSide: d.laterality === 'PER_SIDE',
                  alternating: d.laterality === 'ALTERNATING',
                },
                load,
                effort: activity.effort,
                enduranceMetrics: [],
              },
            };
          }
          knownMinimumSeconds += activity.seconds;
          const prescription = {
            execution: null,
            load: null,
            effort: activity.effort,
            enduranceMetrics: [],
          };
          if (activity.kind === 'ENDURANCE') {
            if (activity.mode === 'RUN') {
              const current = context.training.currentRunningDistanceKm;
              if (
                current.status !== 'CONFIRMED' ||
                // Capacity 0 ("ainda não corro") admits no running bout.
                current.value <= 0 ||
                (activity.distanceKm !== null &&
                  activity.distanceKm > current.value) ||
                (activity.distanceKm === null &&
                  (activity.seconds > 120 ||
                    activity.intensity === 'HIGH' ||
                    activity.effort?.kind !== 'RPE' ||
                    activity.effort.value > 5))
              )
                add(
                  `${path}.distanceKm`,
                  'CONTINUOUS_RUN_EXCEEDS_CONFIRMED_CAPACITY_OR_UNKNOWN',
                  'SAFETY',
                  'AGGRESSIVE_PROGRESSION',
                );
            }
            if (
              strategy.modality === 'WALKING' &&
              activity.mode === 'RUN' &&
              !strategy.runningTransitionAuthorized
            )
              add(
                `${path}.mode`,
                'RUN_NOT_AUTHORIZED',
                'SAFETY',
                'ENDURANCE_MODE_CONFLICT',
              );
            return {
              ...base,
              kind: 'ENDURANCE',
              mode: activity.mode,
              durationMinutes: activity.seconds / 60,
              distanceKm: activity.distanceKm,
              intensity: activity.intensity,
              prescription,
            };
          }
          if (activity.kind === 'MOBILITY')
            return {
              ...base,
              kind: 'MOBILITY',
              repetitions: null,
              holdSeconds: null,
              durationSeconds: activity.seconds,
              prescription,
            };
          return {
            ...base,
            kind: 'TIMED',
            durationSeconds: activity.seconds,
            workSeconds: null,
            recoverySeconds: null,
            rounds: 1,
            intensity: activity.intensity,
            prescription,
          };
        },
      );
      if (
        (clock.format === 'SEQUENTIAL' || clock.format === 'ROUNDS') &&
        knownMinimumSeconds * cycles > seconds
      )
        add(
          `${blockKey}.clock`,
          'KNOWN_DOSE_EXCEEDS_ALLOCATION',
          'STRUCTURAL',
          'SESSION_DURATION_EXCEEDED',
        );
      if (clock.format === 'EMOM') {
        for (const [i, a] of block.activities.entries()) {
          const minimum =
            a.kind === 'RESISTANCE'
              ? a.dose.unit === 'SECONDS'
                ? a.dose.maximum * (a.dose.laterality === 'PER_SIDE' ? 2 : 1)
                : 0
              : a.seconds;
          if (minimum > 60)
            add(
              `${blockKey}.activities[${i}]`,
              'DOSE_EXCEEDS_EMOM_SLOT',
              'STRUCTURAL',
              'WORK_STRUCTURE_INVALID',
            );
        }
      }
      if (
        clock.format === 'INTERVAL' &&
        (block.activities.length !== 1 || block.activities[0].kind !== 'TIMED')
      )
        add(
          `${blockKey}.clock`,
          'INTERVAL_REQUIRES_ONE_TIMED_WORK_DOSE',
          'STRUCTURAL',
          'WORK_STRUCTURE_INVALID',
        );
      if (
        (clock.format === 'AMRAP' || clock.format === 'FOR_TIME') &&
        knownMinimumSeconds * (clock.format === 'FOR_TIME' ? clock.rounds : 1) >
          seconds
      )
        add(
          `${blockKey}.clock`,
          'ONE_PASS_EXCEEDS_CAP',
          'STRUCTURAL',
          'WORK_STRUCTURE_INVALID',
        );
      if (
        (clock.format === 'AMRAP' || clock.format === 'FOR_TIME') &&
        block.activities.some((a) => a.progression.some((p) => p.change !== 0))
      )
        add(
          `${blockKey}.progression`,
          'UNKNOWN_ROUND_COUNT_PROGRESSION_BASE',
          'STRUCTURAL',
        );
      // Intervals use the canonical work duration; recovery is not a second activity.
      // V2's activity clock excludes the final recovery, while block.work includes
      // it. Both are derived here; the historical canonicalizer remains unchanged.
      const normalizedActivities =
        clock.format === 'INTERVAL'
          ? activities.map(
              (a): WorkoutActivityV2 =>
                a.kind === 'TIMED'
                  ? {
                      ...a,
                      durationSeconds: seconds - clock.recoverySeconds,
                      workSeconds: intervalWorkSeconds,
                      recoverySeconds: clock.recoverySeconds,
                      rounds: clock.rounds,
                      alerts: [
                        ...a.alerts,
                        `Após o último ciclo, complete ${clock.recoverySeconds} segundos de recuperação para encerrar o bloco.`,
                      ],
                    }
                  : a,
            )
          : activities;
      const work =
        clock.format === 'SEQUENTIAL'
          ? null
          : {
              format: clock.format,
              durationSeconds: seconds,
              rounds:
                clock.format === 'EMOM'
                  ? clock.cycles * activities.length
                  : clock.format === 'ROUNDS' ||
                      clock.format === 'INTERVAL' ||
                      clock.format === 'FOR_TIME'
                    ? clock.rounds
                    : null,
              intervalSeconds:
                clock.format === 'EMOM'
                  ? 60
                  : clock.format === 'INTERVAL'
                    ? intervalWorkSeconds + clock.recoverySeconds
                    : null,
              movementActivityKeys: activities.map((a) => a.activityKey),
            };
      return {
        blockKey,
        type: block.type,
        title: block.title,
        estimatedDurationMinutes: seconds / 60,
        activities: normalizedActivities,
        work,
      };
    });
    const duration = blocks.reduce(
      (sum, block) => sum + block.estimatedDurationMinutes,
      0,
    );
    if (
      strategy.sessionDurationMinutes.status !== 'NOT_SET' &&
      duration > strategy.sessionDurationMinutes.value
    )
      add(
        `${sessionKey}.duration`,
        'TOTAL_ALLOCATION_EXCEEDS_AVAILABILITY',
        'STRUCTURAL',
        'SESSION_DURATION_EXCEEDED',
      );
    const current = context.training.currentRunningDistanceKm;
    // Continuous capacity is not a session-volume baseline. Walk recovery
    // separates bouts; adjacent RUN entries must not split one excessive bout.
    // With no observed session-volume evidence, keep run/walk admission bounded
    // (not a promise of clinical safety or an invented pace conversion).
    let continuousKm = 0;
    let continuousSeconds = 0;
    let unknownDistance = false;
    let totalKm = 0;
    let totalTimedRunSeconds = 0;
    let walkSeconds = 0;
    let runSeconds = 0;
    let excessiveBout = false;
    for (const block of session.blocks) {
      const repeats =
        block.clock.format === 'ROUNDS' || block.clock.format === 'FOR_TIME'
          ? block.clock.rounds
          : block.clock.format === 'EMOM'
            ? block.clock.cycles
            : 1;
      for (let repeat = 0; repeat < repeats; repeat += 1) {
        for (const activity of block.activities) {
          if (activity.kind === 'ENDURANCE' && activity.mode === 'WALK') {
            walkSeconds += activity.seconds;
            continuousKm = 0;
            continuousSeconds = 0;
            unknownDistance = false;
          } else if (activity.kind === 'ENDURANCE' && activity.mode === 'RUN') {
            runSeconds += activity.seconds;
            continuousKm += activity.distanceKm ?? 0;
            totalKm += activity.distanceKm ?? 0;
            continuousSeconds += activity.seconds;
            unknownDistance ||= activity.distanceKm === null;
            if (activity.distanceKm === null)
              totalTimedRunSeconds += activity.seconds;
            excessiveBout ||=
              current.status !== 'CONFIRMED' ||
              (current.status === 'CONFIRMED' &&
                continuousKm > current.value) ||
              (unknownDistance && continuousSeconds > 120);
          }
        }
      }
    }
    if (
      excessiveBout ||
      (current.status === 'CONFIRMED' && totalKm > current.value * 2) ||
      totalTimedRunSeconds > 600 ||
      ((totalTimedRunSeconds > 120 ||
        (current.status === 'CONFIRMED' && totalKm > current.value)) &&
        walkSeconds < runSeconds)
    )
      add(
        `${sessionKey}.distanceKm`,
        'SESSION_RUNNING_VOLUME_EXCEEDS_BASELINE',
        'SAFETY',
        'AGGRESSIVE_PROGRESSION',
      );
    attachProgression(
      session.progression,
      sessionKey,
      weighted(session.blocks),
      1,
      `na sessão ${si + 1}`,
      'SESSION',
    );
    if (
      session.blocks.some(
        (b) => b.clock.format === 'AMRAP' || b.clock.format === 'FOR_TIME',
      ) &&
      session.progression.some((r) => r.change !== 0)
    )
      add(
        `${sessionKey}.progression`,
        'UNKNOWN_COMPLETED_VOLUME',
        'STRUCTURAL',
      );
    return {
      sessionKey,
      sequence: si + 1,
      label: session.label,
      weekday: session.weekday,
      estimatedDurationMinutes: duration,
      blocks,
    };
  });
  attachProgression(
    draft.progression,
    'WEEK',
    draft.sessions.flatMap((s) => weighted(s.blocks)),
  );
  if (
    draft.sessions.some((s) =>
      s.blocks.some(
        (b) => b.clock.format === 'AMRAP' || b.clock.format === 'FOR_TIME',
      ),
    ) &&
    draft.progression.some((r) => r.change !== 0)
  )
    add('progression', 'UNKNOWN_COMPLETED_VOLUME', 'STRUCTURAL');
  if (changedMetrics.size > 1 || changedScopes.size > 1)
    add(
      'progression',
      'OVERLAPPING_SCOPES_OR_VARIABLES',
      'SAFETY',
      'AGGRESSIVE_PROGRESSION',
    );
  const candidate: GeneratedWorkoutPlanV2Candidate = {
    artifactType: context.artifactType,
    modality: draft.modality,
    objective: draft.objective,
    secondaryObjectives: strategy.secondaryObjectives,
    title: draft.title,
    sessions,
    progression,
    substitutions: [],
    adaptationRules: draft.adaptationRules,
    safetyFlags: context.safetySignals,
  };
  if (substitutionKey && original?.length === 1) {
    const proposal = candidate.sessions.flatMap((s) =>
      s.blocks.flatMap((b) => b.activities),
    )[0];
    const source = original[0];
    const dose = (a: WorkoutActivityV2) =>
      a.kind === 'STRENGTH'
        ? [a.kind, a.sets, a.prescription, a.restSeconds, a.intensity]
        : a.kind === 'TIMED'
          ? [
              a.kind,
              a.durationSeconds,
              a.workSeconds,
              a.recoverySeconds,
              a.rounds,
              a.intensity,
              a.prescription,
            ]
          : a.kind === 'ENDURANCE'
            ? [
                a.kind,
                a.mode,
                a.durationMinutes,
                a.distanceKm,
                a.intensity,
                a.prescription,
              ]
            : [
                a.kind,
                a.durationSeconds,
                a.holdSeconds,
                a.repetitions,
                a.prescription,
              ];
    if (
      !proposal ||
      proposal.movementPattern !== source.movementPattern ||
      JSON.stringify(dose(proposal)) !== JSON.stringify(dose(source))
    )
      add(
        'sessions',
        'SUBSTITUTION_CANNOT_CHANGE_AUTHORIZED_DOSE',
        'SAFETY',
        'SUBSTITUTION_FUNCTION_MISMATCH',
      );
  }
  issues.push(
    ...workoutExecutableProgrammingIssues(
      candidate,
      context,
      strategy,
      semanticRevision,
    ),
  );
  if (issues.length) throw new WorkoutDraftCompilationError(issues);
  try {
    return new WorkoutPlanV2Parser().parse(JSON.stringify(candidate));
  } catch {
    throw new WorkoutDraftCompilationError([
      {
        code: 'INVALID_PARAMETER',
        severity: 'ERROR',
        category: 'STRUCTURAL',
        path: '$',
        reason: 'V2_REPRESENTATION_LIMIT',
      },
    ]);
  }
}

/** Repair requests may change a candidate, never approve/normalize unsafe content. */
export function workoutDraftRepairAllowed(
  issues: readonly WorkoutPlanValidationIssue[],
): boolean {
  return (
    issues.some((i) => i.severity === 'ERROR') &&
    issues
      .filter((i) => i.severity === 'ERROR')
      .every(
        (i) =>
          i.category !== 'SAFETY' &&
          i.category !== 'EVIDENCE' &&
          ![
            'LIMITATION_CONFLICT',
            'INTENSITY_EXCESSIVE',
            'TECHNICAL_MOVEMENT_UNSAFE',
            'AGGRESSIVE_PROGRESSION',
            'VOLUME_EXCESSIVE',
            'EQUIPMENT_UNAVAILABLE',
            'UNAUTHORIZED_EQUIPMENT_REFERENCE',
            'UNAUTHORIZED_EXACT_LOAD',
            'UNAUTHORIZED_EXACT_PACE',
            'UNAUTHORIZED_EXACT_POWER',
            'UNAUTHORIZED_EXACT_HEART_RATE',
            'ENVIRONMENT_INCOMPATIBLE',
            'MODALITY_ACTIVITY_CONFLICT',
            'ENDURANCE_MODE_CONFLICT',
            'SUBSTITUTION_FUNCTION_MISMATCH',
          ].includes(i.code),
      )
  );
}
