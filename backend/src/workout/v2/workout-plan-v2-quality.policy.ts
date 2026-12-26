import type {
  GeneratedWorkoutPlanV2Candidate,
  WorkoutPlanValidationIssue,
  WorkoutActivityV2,
  WorkoutBlockV2,
} from './workout-plan-v2.contract';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import { ConversationPublicAnswerBoundaryService } from '../../conversation/runtime/conversation-public-answer-boundary.service';
import { workoutPublicTextIssues } from './workout-public-text.policy';
import { workoutPrescriptionTextConstraints } from './workout-prescription.policy';
import {
  estimateWorkoutSession,
  mandatoryWorkoutBlockMinutes,
} from './workout-duration-estimator';

const publicBoundary = new ConversationPublicAnswerBoundaryService();

/** Single-pass timed holds cannot fit in a shorter shared clock. No WOD estimates. */
export function workoutSinglePassClockIssue(
  block: WorkoutBlockV2,
): WorkoutPlanValidationIssue | null {
  const work = block.work;
  if (
    !work ||
    work.rounds !== 1 ||
    !['WARM_UP', 'COOLDOWN'].includes(block.type) ||
    !['CONTINUOUS', 'OTHER'].includes(work.format) ||
    !block.activities.length
  )
    return null;
  let explicitSeconds = 0;
  for (const activity of block.activities) {
    const execution = activity.prescription?.execution;
    if (
      activity.kind !== 'STRENGTH' ||
      execution?.kind !== 'SECONDS' ||
      execution.minimum === null
    )
      return null;
    explicitSeconds +=
      activity.sets * execution.minimum * (execution.perSide ? 2 : 1);
  }
  return Number.isFinite(explicitSeconds) &&
    explicitSeconds > work.durationSeconds
    ? {
        code: 'WORK_STRUCTURE_INVALID',
        severity: 'ERROR',
        category: 'STRUCTURAL',
        reason: 'EXPLICIT_SEQUENTIAL_DOSE_EXCEEDS_CLOCK',
        path: `${block.blockKey}.work.durationSeconds`,
      }
    : null;
}

/** Quality of new strength programming, not a fixed split, exercise catalog or time ratio. */
export function workoutGymPrimaryWorkIssues(
  candidate: GeneratedWorkoutPlanV2Candidate,
  context: WorkoutPlanningContext,
): readonly WorkoutPlanValidationIssue[] {
  if (
    candidate.modality !== 'GYM_STRENGTH' ||
    !['WEEKLY_PLAN', 'SINGLE_SESSION', 'PLAN_ADAPTATION'].includes(
      candidate.artifactType,
    ) ||
    !['STRENGTH', 'HYPERTROPHY', 'WEIGHT_LOSS'].includes(candidate.objective)
  )
    return [];
  const preparation = new Set(['WARM_UP', 'MOBILITY', 'COOLDOWN', 'RECOVERY']);
  const primaryBlocks = (session: (typeof candidate.sessions)[number]) =>
    session.blocks
      .filter((block) => !preparation.has(block.type))
      .map((block) => ({
        ...block,
        activities: block.activities.filter(
          (activity) =>
            (activity.kind === 'STRENGTH' &&
              activity.movementPattern !== 'MOBILITY') ||
            (activity.kind === 'TIMED' &&
              !['MOBILITY', 'LOCOMOTION'].includes(activity.movementPattern)),
        ),
      }))
      .filter((block) => block.activities.length > 0);
  const weekHasPrimaryWork = candidate.sessions.some(
    (session) => primaryBlocks(session).length > 0,
  );
  const issues: WorkoutPlanValidationIssue[] = [];
  for (const session of candidate.sessions) {
    const blocks = primaryBlocks(session);
    const recoveryLabel =
      /\b(?:recuperacao|recuperativo|descanso ativo|recovery|deload)\b/u.test(
        session.label
          .normalize('NFD')
          .replace(/\p{Diacritic}/gu, '')
          .toLowerCase(),
      );
    const recoveryDay =
      weekHasPrimaryWork &&
      recoveryLabel &&
      session.blocks.every(
        (block) =>
          preparation.has(block.type) &&
          block.activities.every(
            (activity) =>
              !('intensity' in activity) ||
              ['LIGHT', 'CONVERSATIONAL'].includes(activity.intensity),
          ),
      );
    if (recoveryDay) continue;
    const explicitResistanceFocus =
      ['STRENGTH', 'HYPERTROPHY'].includes(candidate.objective) ||
      context.training.muscleFocus.status === 'CONFIRMED';
    const constrained =
      context.movementConstraints.length > 0 ||
      context.safetySignals.length > 0;
    if (!blocks.length) {
      issues.push({
        code: 'GYM_PRIMARY_WORK_MISSING',
        severity: constrained ? 'WARNING' : 'ERROR',
        category: 'QUALITY',
        reason: 'NO_PRIMARY_RESISTANCE_WORK',
        path: session.sessionKey,
      });
      continue;
    }
    const preparationMinutes = session.blocks
      .filter((block) => preparation.has(block.type))
      .reduce((total, block) => total + mandatoryWorkoutBlockMinutes(block), 0);
    const main = estimateWorkoutSession({ ...session, blocks });
    // Only a proven displacement is blocking. Uncertain estimates and known
    // limitations remain review signals; counting activities is not a time budget.
    if (preparationMinutes > main.maximumMinutes)
      issues.push({
        code: 'GYM_PREPARATION_DOMINATES',
        severity:
          constrained || main.confidence === 'LOW' || !explicitResistanceFocus
            ? 'WARNING'
            : 'ERROR',
        category: 'QUALITY',
        reason: 'EXPLICIT_PREPARATION_EXCEEDS_PRIMARY_UPPER_BOUND',
        path: session.sessionKey,
      });
  }
  return issues;
}

/** Executable timed locomotion needs no anatomical identity or exercise-name catalog. */
export function isExecutableWorkoutTimedLocomotion(
  activity: WorkoutActivityV2,
): boolean {
  if (
    activity.kind !== 'TIMED' ||
    activity.movementPattern !== 'LOCOMOTION' ||
    !Number.isSafeInteger(activity.durationSeconds) ||
    activity.durationSeconds <= 0 ||
    activity.durationSeconds > 7200 ||
    workoutStructuralActivityIssue(activity)?.severity === 'ERROR' ||
    hasInvalidWorkoutActivityName(activity.name)
  )
    return false;
  const text = [activity.name, activity.instruction, ...activity.alerts].join(
    '\n',
  );
  if (
    [activity.name, activity.instruction, ...activity.alerts].some(
      (value) => publicBoundary.projectStructuredText(value) === null,
    ) ||
    workoutPublicTextIssues(
      text,
      workoutPrescriptionTextConstraints(activity),
      activity.activityKey,
    ).length
  )
    return false;
  return (
    activity.name.trim().length > 0 && activity.instruction.trim().length > 0
  );
}

export function workoutStructuralActivityIssue(
  activity: WorkoutActivityV2,
): WorkoutPlanValidationIssue | null {
  if (activity.kind === 'ENDURANCE') {
    const name = activity.name
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .trim()
      .toLowerCase();
    const cycling =
      /^(?:(?:treino|passeio)\s+(?:de\s+)?)?(?:bicicleta|bike|ciclismo|pedalada)\b/u.test(
        name,
      );
    const foot =
      /^(?:(?:treino|passeio)\s+(?:de\s+)?)?(?:caminhada|corrida|caminhar|correr)\b/u.test(
        name,
      );
    const running = /\b(?:corrida|correr|trote|jogging|sprint|run)\b/u.test(
      name,
    );
    if (
      activity.mode === 'CYCLE'
        ? foot || activity.equipment.includes('TREADMILL')
        : cycling ||
          activity.equipment.includes('BIKE') ||
          // Representation consistency, independent of transition authorization.
          // Walking's prohibition is checked only by the WALKING modality guard.
          (activity.mode === 'WALK' &&
            (running || asksToRun(activity.instruction)))
    )
      return {
        code: 'ENDURANCE_MODE_CONFLICT',
        severity: 'ERROR',
        path: activity.activityKey,
      };
  }
  if (activity.kind === 'TIMED') {
    if (activity.movementPattern === 'LOCOMOTION') {
      const name = activity.name
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase();
      // Detect contradictory representations; these terms are not an acceptance vocabulary.
      const foot =
        /\b(?:caminhada|caminhar|walking|walk|corrida|correr|trote|jogging|run)\b/u.test(
          name,
        );
      const cycling = /\b(?:ciclismo|pedalada|bike|bicicleta|cycling)\b/u.test(
        name,
      );
      if (
        (foot && (cycling || activity.equipment.includes('BIKE'))) ||
        (cycling && activity.equipment.includes('TREADMILL'))
      )
        return {
          code: 'ENDURANCE_MODE_CONFLICT',
          severity: 'ERROR',
          path: activity.activityKey,
        };
    }
    const minimum =
      (activity.workSeconds ?? 0) * activity.rounds +
      (activity.recoverySeconds ?? 0) * Math.max(0, activity.rounds - 1);
    if (activity.workSeconds !== null && minimum > activity.durationSeconds)
      return {
        code: 'TIMED_DURATION_IMPOSSIBLE',
        severity: 'ERROR',
        path: activity.activityKey,
      };
    if (
      activity.workSeconds === null ||
      (activity.rounds > 1 && activity.recoverySeconds === null)
    )
      return {
        code: 'TIMED_DURATION_UNCERTAIN',
        severity: 'WARNING',
        path: activity.activityKey,
      };
  }
  return null;
}

/** An order to run opening a sentence; "não corra" and "trechos de corrida"
 * are not orders. */
function asksToRun(instruction: string): boolean {
  return /(?:^|[.!;]\s*)(?:corra|trote)\b/u.test(
    instruction.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase(),
  );
}

/** Names identify executable activities; negative coaching instructions are untouched. */
export function hasInvalidWorkoutActivityName(name: string): boolean {
  const value = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase();
  return (
    /\b(?:nao disponivel|indisponivel|nao definido|nao informad[oa]|a definir|placeholder|pendente|ausente)\b/u.test(
      value,
    ) ||
    /^(?:sem|nenhum[ao]?)\s+(?:equipamento|exercicio|atividade|bicicleta)\b/u.test(
      value,
    ) ||
    /^(?:substituir|selecionar|escolher|inserir|definir|gerar)\b/u.test(
      value,
    ) ||
    /^(?:n\/a|null|undefined|tbd|[-?]+)$/u.test(value)
  );
}

export function workoutWeeklyRecoveryIssues(
  candidate: GeneratedWorkoutPlanV2Candidate,
  context: WorkoutPlanningContext,
): readonly WorkoutPlanValidationIssue[] {
  const available = context.training.availableTrainingDays;
  if (
    !candidate.sessions.every((session) => session.weekday) &&
    (available.status !== 'CONFIRMED' ||
      available.value.length < candidate.sessions.length)
  )
    return [];
  const order = [
    'MONDAY',
    'TUESDAY',
    'WEDNESDAY',
    'THURSDAY',
    'FRIDAY',
    'SATURDAY',
    'SUNDAY',
  ];
  const sessions = candidate.sessions.map((session, index) => ({
    session,
    day: order.indexOf(
      session.weekday ??
        (available.status === 'CONFIRMED' ? available.value[index] : ''),
    ),
  }));
  const issues: WorkoutPlanValidationIssue[] = [];
  // Quality signal only: keep AI-owned weekdays and never reject or repair on it.
  if (
    candidate.modality === 'GYM_STRENGTH' &&
    available.status === 'CONFIRMED' &&
    available.value.length >= 5 &&
    sessions.length === 4 &&
    sessions.every(
      ({ session, day }) =>
        day >= 0 &&
        session.blocks.some((block) =>
          block.activities.some(
            (activity) =>
              activity.kind === 'STRENGTH' && activity.intensity !== 'LIGHT',
          ),
        ),
    ) &&
    sessions.some(({ day }) =>
      [1, 2, 3].every((offset) =>
        sessions.some((item) => item.day === (day + offset) % 7),
      ),
    )
  )
    issues.push({
      code: 'CONSECUTIVE_STRENGTH_DAYS',
      severity: 'WARNING',
      path: 'sessions',
    });
  for (const current of sessions) {
    const next = sessions.find((item) => item.day === (current.day + 1) % 7);
    if (current.day < 0 || !next) continue;
    const loaded = (session: typeof current.session) =>
      session.blocks
        .flatMap((block) => block.activities)
        .filter(
          (activity) =>
            activity.kind === 'STRENGTH' && activity.intensity !== 'LIGHT',
        );
    for (const pattern of ['SQUAT', 'HINGE', 'PUSH', 'PULL'] as const) {
      const volume = (session: typeof current.session) =>
        loaded(session).reduce(
          (sum, activity) =>
            sum +
            (activity.kind === 'STRENGTH' &&
            activity.movementPattern === pattern
              ? activity.sets
              : 0),
          0,
        );
      const threshold =
        context.training.experience.status !== 'NOT_SET' &&
        context.training.experience.value === 'BEGINNER'
          ? 4
          : 6;
      if (
        volume(current.session) >= threshold &&
        volume(next.session) >= threshold
      )
        issues.push({
          code: 'WEEKLY_RECOVERY_OVERLAP',
          severity: 'WARNING',
          path: `${current.session.sessionKey}.${next.session.sessionKey}.${pattern}`,
        });
    }
  }
  return issues;
}
