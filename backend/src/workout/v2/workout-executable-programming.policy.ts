import type {
  GeneratedWorkoutPlanV2Candidate,
  WorkoutActivityV2,
  WorkoutPlanValidationIssue,
} from './workout-plan-v2.contract';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type { WorkoutPlanningStrategy } from './workout-planning-strategy.contract';

const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

function requiresUnconfirmedHomeSupport(text: string, revision = 13): boolean {
  const value = normalize(text);
  for (const match of value.matchAll(
    /\b(?:cadeira|caixa|mesa|degrau|parede|apoio (?:firme|elevado))\b/gu,
  )) {
    const prefix = value.slice(Math.max(0, match.index - 55), match.index);
    if (
      /\b(?:sem|nao (?:use|usar|utilize|utilizar|precisa de|necessita de))\s+(?:uma?\s+)?$/u.test(
        prefix,
      )
    )
      continue;
    if (match[0] === 'caixa' && /respiracao (?:em|de)\s+$/u.test(prefix))
      continue;
    if (
      revision >= 15 &&
      (match[0] === 'caixa' || match[0] === 'cadeira') &&
      /^\s+imaginaria\b/u.test(value.slice(match.index + match[0].length))
    )
      continue;
    // A squat cue ("como se fosse sentar numa cadeira") asks for no chair.
    if (
      revision >= 15 &&
      match[0] === 'cadeira' &&
      /\bcomo se (?:fosse )?(?:sentar|sentasse) (?:em uma |numa |na )$/u.test(
        prefix,
      )
    )
      continue;
    return true;
  }
  return false;
}

/** V13 generation contract only. Never run editorial checks when reading old plans. */
export function workoutExecutableProgrammingIssues(
  candidate: GeneratedWorkoutPlanV2Candidate,
  context: WorkoutPlanningContext,
  strategy: WorkoutPlanningStrategy,
  revision = 13,
): readonly WorkoutPlanValidationIssue[] {
  const issues: WorkoutPlanValidationIssue[] = [];
  const add = (
    code: WorkoutPlanValidationIssue['code'],
    path: string,
    reason: string,
    category: WorkoutPlanValidationIssue['category'] = 'SAFETY',
  ) => issues.push({ code, path, reason, category, severity: 'ERROR' });
  const beginner =
    strategy.experience.status !== 'NOT_SET' &&
    strategy.experience.value === 'BEGINNER';
  const limited =
    context.safetySignals.length > 0 || context.movementConstraints.length > 0;
  const all: WorkoutActivityV2[] = [];
  const home =
    strategy.modality === 'HOME_WORKOUT' ||
    (revision >= 14 &&
      strategy.environment.status !== 'NOT_SET' &&
      strategy.environment.value === 'HOME');
  if (home) {
    const fields: Array<readonly [string, string]> = [
      ['title', candidate.title],
      ...candidate.adaptationRules.map(
        (text, index) => [`adaptationRules.${index}`, text] as const,
      ),
      ...candidate.progression.map(
        (rule) =>
          [rule.ruleKey, `${rule.conditionCode} ${rule.actionCode}`] as const,
      ),
      ...candidate.sessions.flatMap((session) => [
        [session.sessionKey, session.label] as const,
        ...session.blocks.map(
          (block) => [block.blockKey, block.title] as const,
        ),
      ]),
    ];
    for (const [path, text] of fields)
      if (requiresUnconfirmedHomeSupport(text, revision))
        add(
          'UNAUTHORIZED_EQUIPMENT_REFERENCE',
          path,
          'UNCONFIRMED_HOME_SUPPORT',
          'EVIDENCE',
        );
  }
  for (const session of candidate.sessions) {
    for (const block of session.blocks) {
      all.push(...block.activities);
      for (const activity of block.activities) {
        const execution = activity.prescription?.execution;
        const effort = activity.prescription?.effort;
        if (
          (limited &&
            'intensity' in activity &&
            ['MODERATE', 'HIGH'].includes(activity.intensity)) ||
          (beginner &&
            (execution?.kind === 'MAXIMUM_TECHNICAL_REPS' ||
              effort?.kind === 'TECHNICAL_FAILURE' ||
              effort?.kind === 'MAXIMUM_TECHNICAL_REPS'))
        )
          add(
            'INTENSITY_EXCESSIVE',
            activity.activityKey,
            'EXPERIENCE_OR_LIMITATION_ENVELOPE',
          );
        if (home) {
          const text = [
            activity.name,
            activity.instruction,
            ...activity.alerts,
          ].join('\n');
          // Infrastructure is not implied by HOME/BODYWEIGHT. These are dependency
          // terms, not an exercise catalog; negative warnings remain permissible.
          if (requiresUnconfirmedHomeSupport(text, revision)) {
            add(
              'UNAUTHORIZED_EQUIPMENT_REFERENCE',
              activity.activityKey,
              'UNCONFIRMED_HOME_SUPPORT',
              'EVIDENCE',
            );
          }
        }
      }
      const work = block.work;
      if (work && !['AMRAP', 'FOR_TIME'].includes(work.format)) {
        for (const activity of block.activities)
          if (
            activity.kind === 'TIMED' &&
            activity.durationSeconds > work.durationSeconds
          )
            add(
              'WORK_STRUCTURE_INVALID',
              `${block.blockKey}.${activity.activityKey}`,
              'ACTIVITY_EXCEEDS_SHARED_CLOCK',
              'STRUCTURAL',
            );
      }
      if (work && ['ROUNDS', 'CONTINUOUS', 'OTHER'].includes(work.format)) {
        let minimum = 0;
        for (const activity of block.activities) {
          const e = activity.prescription?.execution;
          if (
            activity.kind === 'STRENGTH' &&
            e?.kind === 'SECONDS' &&
            e.minimum !== null
          ) {
            minimum +=
              activity.sets * e.minimum * (e.perSide ? 2 : 1) +
              Math.max(0, activity.sets - 1) * activity.restSeconds;
          } else if (
            activity.kind === 'MOBILITY' &&
            activity.durationSeconds !== null
          )
            minimum += activity.durationSeconds;
          else if (activity.kind === 'ENDURANCE')
            minimum += activity.durationMinutes * 60;
          else if (activity.kind === 'TIMED')
            minimum += activity.durationSeconds;
          else if (activity.kind === 'STRENGTH')
            minimum += Math.max(0, activity.sets - 1) * activity.restSeconds;
        }
        // For a fixed number of sequential rounds, every round must fit. AMRAP
        // and FOR_TIME caps are intentionally excluded: no invented rep tempo.
        const rounds = work.format === 'ROUNDS' ? (work.rounds ?? 1) : 1;
        if (work.format === 'ROUNDS' && work.rounds === null)
          add(
            'WORK_STRUCTURE_INVALID',
            block.blockKey,
            'FIXED_ROUNDS_REQUIRED',
            'STRUCTURAL',
          );
        // Unknown repetition tempo contributes zero; the known lower bound alone
        // can prove impossibility without inventing execution speed.
        if (minimum * rounds > work.durationSeconds)
          add(
            'WORK_STRUCTURE_INVALID',
            `${block.blockKey}.work.durationSeconds`,
            'SEQUENTIAL_DOSE_EXCEEDS_SHARED_CLOCK',
            'STRUCTURAL',
          );
      }
    }
  }
  for (const rule of candidate.progression) {
    if (rule.state !== 'PROGRESS') continue;
    if (
      rule.maximumChangePercent >
      strategy.progressionPolicy.maximumWeeklyIncreasePercent
    )
      add(
        'AGGRESSIVE_PROGRESSION',
        rule.ruleKey,
        'PROGRESSION_EXCEEDS_CONTEXTUAL_CAP',
      );
    const action = normalize(rule.actionCode).replace(/_/gu, ' ');
    // Only explicit arithmetic: never infer an increase from opaque rule codes.
    const series =
      /\b(?:aumentar|adicionar|acrescentar)\s+(\d+)\s+series?\b/u.exec(action);
    if (series && revision < 14) {
      const increment = Number(series[1]);
      const sets = all.filter(
        (a) => a.kind === 'STRENGTH' && a.movementPattern !== 'MOBILITY',
      );
      if (
        sets.some(
          (a) =>
            a.kind === 'STRENGTH' &&
            (increment / a.sets) * 100 > rule.maximumChangePercent,
        )
      )
        add(
          'AGGRESSIVE_PROGRESSION',
          rule.ruleKey,
          'EXPLICIT_SET_INCREMENT_EXCEEDS_DECLARED_PERCENT',
        );
    }
  }
  return issues;
}
