import type {
  WorkoutPlanningStrategy,
  WorkoutBlockType,
} from './workout-planning-strategy.contract';
import type {
  WorkoutActivityV2,
  GeneratedWorkoutPlanV2Candidate,
  WorkoutPlanValidationIssue,
} from './workout-plan-v2.contract';

// V15 only. Removes a running word only when a negation directly governs it
// ("não é corrida", "nada de corrida", "em vez de correr", "sem precisar
// correr"). An intensifier right after it ("evite correr muito", "não precisa
// correr rápido") still admits some running, so that phrase is kept and flagged.
const NEGATED_RUNNING_V15 =
  /\b(?:nao\s+(?:(?:faca|pratique|realize|inicie|comece|e|e\s+preciso|precisa(?:\s+de)?|ha|tem|deve|vai)\s+)?|evite\s+|sem\s+(?:(?:precisar|necessidade)\s+(?:de\s+)?)?|nada\s+de\s+|nem\s+(?!que\b)|em\s+vez\s+de\s+|ao\s+inves\s+de\s+|no\s+lugar\s+de\s+)(?:a\s+|o\s+|um\s+|uma\s+)?(?:corrida|correr|corra|trote|trotes|jogging|jog|sprints?|run(?:\s*\/\s*walk)?|fartlek)\b(?!\s+(?:muito|rapido|tanto|forte|demais|so|apenas)\b)/gu;

function positiveExecutionText(text: string, revision = 14): string {
  const normalized = text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
  if (revision >= 15) return normalized.replace(NEGATED_RUNNING_V15, ' ');
  return normalized
    .split(/[.;!\n]/u)
    .filter((part) => !/^\s*(?:nao|evite|sem)\b/u.test(part))
    .join(' ');
}

const RUNNING_TERMS = {
  // Activity name/instruction.
  ACTIVITY:
    /\b(?:corrida|correr|corra|trote|trotes|jogging|jog|sprints?|run(?:\s*\/\s*walk)?|fartlek)\b/u,
  // Title, adaptation rules, labels, block titles and alerts.
  PUBLIC: /\b(?:corrida|correr|trote|trotes|jogging|sprints?|run|fartlek)\b/u,
} as const;

/** The running term the WALKING check matches after removing legitimate
 * negations, or null. Same rule the validator applies; exported so a repair
 * can name the exact field and term instead of an opaque path. */
export function workoutRunningTerm(
  text: string,
  revision: number,
  scope: keyof typeof RUNNING_TERMS,
): string | null {
  return (
    positiveExecutionText(text, revision).match(RUNNING_TERMS[scope])?.[0] ??
    null
  );
}

export function workoutModalityActivityIssue(
  activity: WorkoutActivityV2,
  block: WorkoutBlockType,
  strategy: WorkoutPlanningStrategy,
  revision = 14,
): WorkoutPlanValidationIssue | null {
  const walking =
    strategy.modality === 'WALKING' &&
    strategy.runningTransitionAuthorized !== true;
  const runningText =
    workoutRunningTerm(
      `${activity.name}. ${activity.instruction}`,
      revision,
      'ACTIVITY',
    ) !== null;
  let invalid = false;
  if (walking)
    invalid =
      (activity.kind === 'ENDURANCE' && activity.mode !== 'WALK') ||
      runningText;
  if (strategy.modality === 'ACTIVE_RECOVERY')
    invalid = 'intensity' in activity && activity.intensity === 'HIGH';
  if (
    strategy.modality === 'CYCLING' &&
    block === 'ENDURANCE' &&
    activity.kind === 'ENDURANCE'
  )
    invalid = activity.mode !== 'CYCLE';
  return invalid
    ? {
        code: 'MODALITY_ACTIVITY_CONFLICT',
        severity: 'ERROR',
        path: activity.activityKey,
      }
    : null;
}

export function workoutModalityPlanIssues(
  candidate: GeneratedWorkoutPlanV2Candidate,
  strategy: WorkoutPlanningStrategy,
  revision = 14,
): readonly WorkoutPlanValidationIssue[] {
  const issues = candidate.sessions.flatMap((session) =>
    session.blocks.flatMap((block) =>
      block.activities.flatMap((activity) => {
        const issue = workoutModalityActivityIssue(
          activity,
          block.type,
          strategy,
          revision,
        );
        return issue ? [issue] : [];
      }),
    ),
  );
  if (
    strategy.modality === 'WALKING' &&
    strategy.runningTransitionAuthorized !== true
  ) {
    const publicTexts = [
      candidate.title,
      ...candidate.adaptationRules,
      ...candidate.sessions.flatMap((session) => [
        session.label,
        ...session.blocks.flatMap((block) => [
          block.title,
          ...block.activities.flatMap((activity) => activity.alerts),
        ]),
      ]),
    ];
    if (
      publicTexts.some(
        (text) => workoutRunningTerm(text, revision, 'PUBLIC') !== null,
      )
    )
      issues.push({
        code: 'MODALITY_ACTIVITY_CONFLICT',
        severity: 'ERROR',
        path: 'modality.publicText',
      });
  }
  // Running plans may legitimately use WALK for warm-up, recovery and beginner run/walk.
  // CrossFit legitimately mixes locomotion, lifting and gymnastics within its WOD roles.
  return issues;
}
