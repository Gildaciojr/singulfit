import type {
  WorkoutPlanningStrategy,
  WorkoutBlockType,
} from './workout-planning-strategy.contract';
import type {
  WorkoutActivityV2,
  GeneratedWorkoutPlanV2Candidate,
  WorkoutPlanValidationIssue,
} from './workout-plan-v2.contract';

// V15 only: clause-level negation. A running term is removed when a negator
// (não, nunca, sem, evite, nem, nada de) precedes it in the same clause, at
// most 8 words before, with nothing that starts another predicate between.
const RUNNING_TOKENS: ReadonlySet<string> = new Set([
  'corrida',
  'correr',
  'corra',
  'trote',
  'trotes',
  'jogging',
  'jog',
  'sprint',
  'sprints',
  'run',
  'fartlek',
]);
// Clause boundaries: punctuation, "mas", "porém" ("e depois" via "e" below).
const CLAUSE_BREAK: ReadonlySet<string> = new Set([
  ',',
  '.',
  ';',
  ':',
  '!',
  '?',
  '(',
  ')',
  '-',
  '–',
  '—',
  'mas',
  'porem',
]);
// Words that coordinate a new action ("sem dor e com trote leve"). Checked on
// the accented token, so the verb "é" never reads as the conjunction "e".
const GOVERNANCE_BREAK: ReadonlySet<string> = new Set([
  'e',
  'ou',
  'com',
  'depois',
  'entao',
  'contudo',
  'todavia',
  'exceto',
  'salvo',
  // Purpose: "sem pressa para correr 1 minuto" still prescribes running.
  'para',
  'pra',
  'até',
]);
// "evite correr muito" / "não precisa correr rápido" still admit running.
const INTENSIFIERS: ReadonlySet<string> = new Set([
  'muito',
  'rapido',
  'tanto',
  'forte',
  'demais',
  'so',
  'apenas',
]);
// Running that happens: "não usar fone durante a corrida".
const RUNNING_CONTEXT: ReadonlySet<string> = new Set([
  'durante',
  'apos',
  'enquanto',
  'ao',
  'na',
  'no',
  'nas',
  'nos',
]);
// After não/nunca these invert it: "não evite", "não fique sem", "não deixe de".
const INVERTERS: ReadonlySet<string> = new Set([
  'evite',
  'sem',
  'deixe',
  'pare',
  'esqueca',
]);
const ARTICLES: ReadonlySet<string> = new Set([
  'a',
  'o',
  'as',
  'os',
  'um',
  'uma',
]);
const SUBSTITUTIONS: ReadonlySet<string> = new Set([
  'em vez de',
  'ao inves de',
  'no lugar de',
]);
const MAX_NEGATION_GAP = 8;

interface ClauseToken {
  readonly raw: string;
  readonly plain: string;
}

function negatesRunningTerm(
  tokens: readonly ClauseToken[],
  start: number,
  index: number,
): boolean {
  const plain = (k: number): string => (k >= start ? tokens[k].plain : '');
  if (INTENSIFIERS.has(tokens[index + 1]?.plain ?? '')) return false;
  // "em vez de / ao invés de / no lugar de" only govern the next term.
  const before = ARTICLES.has(plain(index - 1)) ? index - 2 : index - 1;
  if (
    SUBSTITUTIONS.has(
      [plain(before - 2), plain(before - 1), plain(before)].join(' '),
    )
  )
    return true;
  if (
    RUNNING_CONTEXT.has(plain(index - 1)) ||
    RUNNING_CONTEXT.has(plain(index - 2)) ||
    (['antes', 'depois'].includes(plain(index - 2)) &&
      /^d[aeo]s?$/u.test(plain(index - 1)))
  )
    return false;
  for (
    let k = index - 1;
    k >= start && index - k - 1 <= MAX_NEGATION_GAP;
    k -= 1
  ) {
    const word = tokens[k];
    if (GOVERNANCE_BREAK.has(word.raw)) return false;
    const negator =
      ['nao', 'nunca', 'sem', 'evite'].includes(word.plain) ||
      (word.plain === 'nem' && tokens[k + 1]?.plain !== 'que') ||
      (word.plain === 'de' && plain(k - 1) === 'nada');
    if (!negator) continue;
    if (
      INVERTERS.has(word.plain) &&
      [plain(k - 1), plain(k - 2)].some((w) => w === 'nao' || w === 'nunca')
    )
      return false;
    if (
      (word.plain === 'nao' || word.plain === 'nunca') &&
      tokens.slice(k + 1, index).some((t) => INVERTERS.has(t.plain))
    )
      return false;
    return true;
  }
  return false;
}

function withoutNegatedRunningV15(text: string): string {
  const tokens: ClauseToken[] = [
    ...text
      .toLowerCase()
      .normalize('NFC')
      .matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu),
  ].map(([raw]) => ({
    raw,
    plain: raw.normalize('NFD').replace(/\p{Diacritic}/gu, ''),
  }));
  let start = 0;
  return tokens
    .filter((token, i) => {
      if (CLAUSE_BREAK.has(token.plain)) start = i + 1;
      return !(
        RUNNING_TOKENS.has(token.plain) && negatesRunningTerm(tokens, start, i)
      );
    })
    .map((token) => token.plain)
    .join(' ');
}

function positiveExecutionText(text: string, revision = 14): string {
  if (revision >= 15) return withoutNegatedRunningV15(text);
  const normalized = text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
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
