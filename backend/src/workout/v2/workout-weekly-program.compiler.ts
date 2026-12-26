import { datedModalityLabels } from './dated-workout-sessions';
import type { WorkoutWeekday } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import type {
  GeneratedWorkoutPlanV2Candidate,
  WorkoutPlanValidationIssue,
} from './workout-plan-v2.contract';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type { WorkoutPlanningStrategy } from './workout-planning-strategy.contract';
import type {
  WorkoutClockV14,
  WorkoutPlanDraftV14,
} from './workout-v14.contract';
import {
  compileWorkoutDraftV14,
  WorkoutDraftCompilationError,
} from './workout-v14.compiler';
import { draftSchemaIssue } from './workout-v14.schema';
import { workoutRunningTerm } from './workout-modality-expertise.policy';
import {
  workoutDraftActivitySeconds,
  workoutDraftKnownSeconds,
} from './workout-draft-timing.policy';
import {
  buildWorkoutWeeklyBlueprint,
  workoutWeeklyProgramSchema,
  resolveWeeklyProgramSchema,
  type WeeklyProgramBlock,
  type WorkoutWeeklyBlueprint,
  type WorkoutWeeklyProgram,
} from './workout-weekly-program.contract';

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();
function issue(
  path: string,
  reason: string,
  category: WorkoutPlanValidationIssue['category'] = 'PRESCRIPTION',
  code: WorkoutPlanValidationIssue['code'] = 'INVALID_PARAMETER',
  details?: WorkoutPlanValidationIssue['details'],
): WorkoutPlanValidationIssue {
  return {
    path,
    reason,
    category,
    code,
    severity: 'ERROR',
    ...(details ? { details } : {}),
  };
}
/** Conservative time of ONE circuit round: ~4 s per counted repetition,
 * timed doses at their maximum, and the authored pause after every set. */
function circuitRoundSeconds(block: WeeklyProgramBlock): number {
  return block.activities.reduce((sum, a) => {
    if (a.kind !== 'RESISTANCE') return sum + a.seconds;
    const sides = a.dose.laterality === 'PER_SIDE' ? 2 : 1;
    const work =
      a.dose.unit === 'SECONDS'
        ? a.dose.maximum * sides
        : a.dose.maximum * 4 * sides;
    return sum + a.sets * (work + a.restSeconds);
  }, 0);
}
function clock(block: WeeklyProgramBlock): WorkoutClockV14 {
  const c = block.clock;
  if (c.format === 'SEQUENTIAL' || c.format === 'ROUNDS') {
    const uncertain = block.activities.some(
      (a) => a.kind === 'RESISTANCE' && a.dose.unit !== 'SECONDS',
    );
    return { ...c, allocationSeconds: uncertain ? block.budgetSeconds : null };
  }
  if (c.format === 'AMRAP' || c.format === 'FOR_TIME')
    return { ...c, capSeconds: block.budgetSeconds };
  return c;
}
/** Historical normalization retained only for unmarked operations. New V15
 * operations preserve authored sets and report ambiguous per-round doses for
 * bounded model repair, rather than silently reducing their volume. */
const PER_ROUND_CLOCKS: ReadonlySet<string> = new Set([
  'ROUNDS',
  'FOR_TIME',
  'AMRAP',
  'EMOM',
]);
export function normalizeCircuitSetsPerRound(
  program: WorkoutWeeklyProgram,
): WorkoutWeeklyProgram {
  const block = (b: WeeklyProgramBlock): WeeklyProgramBlock =>
    PER_ROUND_CLOCKS.has(b.clock.format) &&
    b.activities.some((a) => a.kind === 'RESISTANCE' && a.sets > 1)
      ? {
          ...b,
          activities: b.activities.map((a) =>
            a.kind === 'RESISTANCE' && a.sets > 1 ? { ...a, sets: 1 } : a,
          ),
        }
      : b;
  return {
    ...program,
    slots: Object.fromEntries(
      Object.entries(program.slots).map(([key, slot]) => [
        key,
        {
          ...slot,
          ...(slot.warmup ? { warmup: block(slot.warmup) } : {}),
          main: block(slot.main),
          ...(slot.cooldown ? { cooldown: block(slot.cooldown) } : {}),
        },
      ]),
    ),
  };
}
export interface WeeklyProgramTextField {
  readonly field: string;
  readonly text: string;
  readonly scope: 'ACTIVITY' | 'PUBLIC';
}
/** Model-authored V15 texts that reach the WALKING running check: title,
 * weekly rationale, adaptation rules, slot recovery and label (session and
 * main block title) and alerts (PUBLIC); activity name/instruction (ACTIVITY).
 * Engine templates are excluded: they never mention running. Raw provider
 * text is untrusted, so every access is shape-checked. */
export function weeklyProgramTextFields(
  value: unknown,
): WeeklyProgramTextField[] {
  const out: WeeklyProgramTextField[] = [];
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  const push = (
    field: string,
    text: unknown,
    scope: WeeklyProgramTextField['scope'],
  ) => {
    if (typeof text === 'string') out.push({ field, text, scope });
  };
  const each = (v: unknown, visit: (item: unknown, i: number) => void) => {
    if (Array.isArray(v)) v.forEach(visit);
  };
  if (!isRecord(value)) return out;
  push('title', value.title, 'PUBLIC');
  push('weeklyRationale', value.weeklyRationale, 'PUBLIC');
  each(value.adaptationRules, (rule, i) =>
    push(`adaptationRules[${i}]`, rule, 'PUBLIC'),
  );
  if (!isRecord(value.slots)) return out;
  for (const [key, slot] of Object.entries(value.slots)) {
    if (!isRecord(slot)) continue;
    push(`slots.${key}.label`, slot.label, 'PUBLIC');
    push(`slots.${key}.recovery`, slot.recovery, 'PUBLIC');
    for (const phase of ['warmup', 'main', 'cooldown'] as const) {
      const block = slot[phase];
      if (!isRecord(block)) continue;
      each(block.activities, (activity, i) => {
        if (!isRecord(activity)) return;
        const path = `slots.${key}.${phase}.activities[${i}]`;
        push(`${path}.name`, activity.name, 'ACTIVITY');
        push(`${path}.instruction`, activity.instruction, 'ACTIVITY');
        each(activity.alerts, (alert, j) =>
          push(`${path}.alerts[${j}]`, alert, 'PUBLIC'),
        );
      });
    }
  }
  return out;
}
export interface WeeklyRunningTextFinding {
  readonly field: string;
  readonly term: string;
  readonly excerpt: string;
}
/** For a WALKING repair: which field of the rejected draft holds which
 * running term (validator rule, after legitimate negations). Empty outside
 * WALKING or with an authorized running transition. Never logged. */
export function weeklyProgramRunningTextFindings(
  text: string,
  strategy: WorkoutPlanningStrategy,
): WeeklyRunningTextFinding[] {
  if (
    strategy.modality !== 'WALKING' ||
    strategy.runningTransitionAuthorized === true
  )
    return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  return weeklyProgramTextFields(value).flatMap(({ field, text, scope }) => {
    const term = workoutRunningTerm(text, 15, scope);
    return term ? [{ field, term, excerpt: text.slice(0, 240) }] : [];
  });
}
/** `facts.rules` is advisory text for the model, never authorization or
 * evidence. A durable blueprint frozen before it existed (or before its wording
 * changed) must still compile after a deploy, so it is excluded from the
 * freshness comparison; every other fact is still compared strictly. */
function withoutModelRules(
  blueprint: WorkoutWeeklyBlueprint,
  legacyDuration = false,
): unknown {
  const { rules: omitted, ...facts } = blueprint.facts;
  void omitted;
  const slots = legacyDuration
    ? blueprint.slots.map(({ targetSeconds, ...slot }) => slot)
    : blueprint.slots;
  return { ...blueprint, facts, slots };
}
export interface WorkoutWeeklyCompilationOptions {
  /** Frozen on new operations. Unmarked historical replays retain their dose policy. */
  readonly circuitDosePolicy?: 'PRESERVE_AUTHORED_V1';
}

const PROGRESSION_OVER_LIMIT: ReadonlySet<string> = new Set([
  'SCOPED_INCREASE_EXCEEDS_CAP',
  'PROGRESSION_EXCEEDS_CONTEXTUAL_CAP',
]);

/** A future increase above the allowed ceiling is dropped, never accepted: the
 * plan keeps the current dose and is compiled and validated again in full. */
function withoutProgression(text: string): string {
  const value = JSON.parse(text) as WorkoutWeeklyProgram;
  for (const slot of Object.values(value.slots))
    for (const block of [slot.warmup, slot.main, slot.cooldown])
      for (const activity of block?.activities ?? [])
        for (const rule of (
          activity as unknown as {
            progression?: { state: string; change: number }[];
          }
        ).progression ?? [])
          if (rule.state === 'PROGRESS') {
            rule.state = 'MAINTAIN';
            rule.change = 0;
          }
  return JSON.stringify(value);
}

export function compileWorkoutWeeklyProgram(
  text: string,
  context: WorkoutPlanningContext,
  strategy: WorkoutPlanningStrategy,
  blueprint: WorkoutWeeklyBlueprint = buildWorkoutWeeklyBlueprint(
    context,
    strategy,
  ),
  requestText = blueprint.requestText,
  options: WorkoutWeeklyCompilationOptions = {},
): GeneratedWorkoutPlanV2Candidate {
  const compile = (source: string) =>
    compileAuthoredProgram(
      source,
      context,
      strategy,
      blueprint,
      requestText,
      options,
    );
  try {
    return compile(text);
  } catch (error: unknown) {
    if (
      options.circuitDosePolicy !== 'PRESERVE_AUTHORED_V1' ||
      !(error instanceof WorkoutDraftCompilationError) ||
      !error.validation.issues.some((i) =>
        PROGRESSION_OVER_LIMIT.has(i.reason ?? ''),
      )
    )
      throw error;
    return compile(withoutProgression(text));
  }
}

function compileAuthoredProgram(
  text: string,
  context: WorkoutPlanningContext,
  strategy: WorkoutPlanningStrategy,
  blueprint: WorkoutWeeklyBlueprint = buildWorkoutWeeklyBlueprint(
    context,
    strategy,
  ),
  requestText = blueprint.requestText,
  options: WorkoutWeeklyCompilationOptions = {},
): GeneratedWorkoutPlanV2Candidate {
  // Never trust a model-supplied or caller-stale blueprint.
  if (
    !isDeepStrictEqual(
      structuredClone(withoutModelRules(blueprint)),
      structuredClone(
        withoutModelRules(
          buildWorkoutWeeklyBlueprint(context, strategy, requestText),
          blueprint.slots.every((slot) => slot.targetSeconds === undefined),
        ),
      ),
    )
  )
    throw new WorkoutDraftCompilationError([
      issue('$', 'WEEKLY_BLUEPRINT_CONTEXT_MISMATCH', 'EVIDENCE'),
    ]);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = null;
  }
  const schema = workoutWeeklyProgramSchema(blueprint, context, strategy);
  const admission = draftSchemaIssue(value, resolveWeeklyProgramSchema(schema));
  if (admission)
    throw new WorkoutDraftCompilationError([
      issue(admission.split(':')[0], admission.split(':')[1], 'STRUCTURAL'),
    ]);
  // A clock mismatch needs a new prescription. AMRAP changes both pacing
  // and total work, so it cannot be substituted for a fixed EMOM.
  const admitted = value as WorkoutWeeklyProgram;
  const errors: WorkoutPlanValidationIssue[] = [];
  if (options.circuitDosePolicy === 'PRESERVE_AUTHORED_V1') {
    // Each repeated-clock activity denotes one movement dose per round/minute.
    // Multiple sets are an ambiguous proposal, not permission for the backend
    // to delete authored work. Ask for one complete replacement proposal.
    const ambiguous = Object.entries(admitted.slots).flatMap(([key, slot]) =>
      (['warmup', 'main', 'cooldown'] as const).flatMap((phase) => {
        const block = slot[phase];
        if (!block || !PER_ROUND_CLOCKS.has(block.clock.format)) return [];
        return block.activities.flatMap((activity, index) =>
          activity.kind === 'RESISTANCE' && activity.sets > 1
            ? [
                issue(
                  `slots.${key}.${phase}.activities[${index}].sets`,
                  'CIRCUIT_DOSE_IS_PER_ROUND',
                  'STRUCTURAL',
                  'INVALID_PARAMETER',
                  { observed: activity.sets, maximum: 1, unit: 'SETS' },
                ),
              ]
            : [],
        );
      }),
    );
    errors.push(...ambiguous);
  }
  const program =
    options.circuitDosePolicy === 'PRESERVE_AUTHORED_V1'
      ? admitted
      : normalizeCircuitSetsPerRound(admitted);
  const beginner =
    strategy.experience.status !== 'NOT_SET' &&
    strategy.experience.value === 'BEGINNER';
  const signatures: string[] = [];
  const fatiguing: boolean[] = [];
  const weekdays: WorkoutWeekday[] = [
    'MONDAY',
    'TUESDAY',
    'WEDNESDAY',
    'THURSDAY',
    'FRIDAY',
    'SATURDAY',
    'SUNDAY',
  ];
  const sessions = blueprint.slots.map((slot, i) => {
    const modality = slot.modality ?? blueprint.modality;
    const authored = program.slots[slot.key];
    const main = authored.main;
    const covers = (focus: string) =>
      main.activities.some((a) => {
        const identity = a.publicIdentity;
        if (!identity) return false;
        if (focus === 'CHEST' || focus === 'BACK')
          return identity.targetRegion === focus;
        if (focus === 'LEGS')
          return ['HIPS', 'KNEES', 'ANKLES'].includes(identity.targetRegion);
        return (
          identity.targetRegion === 'ELBOWS' &&
          identity.jointAction ===
            (focus === 'BICEPS' ? 'FLEXION' : 'EXTENSION')
        );
      });
    if (slot.focus.some((f) => !covers(f)))
      errors.push(
        issue(slot.key, 'REQUESTED_SESSION_FOCUS_MISSING', 'QUALITY'),
      );
    const fingerprint = (name: string) =>
      normalize(name)
        .replace(/\b(?:with pause|com pausa|controlad[oa])\b/gu, '')
        .replace(/\s+/gu, ' ')
        .trim();
    const names = main.activities.map((a) => fingerprint(a.name));
    if (new Set(names).size !== names.length)
      errors.push(issue(slot.key, 'REDUNDANT_MAIN_EXERCISE', 'QUALITY'));
    signatures.push([...names].sort().join('|'));
    const sets = main.activities.reduce(
      (sum, a) => sum + (a.kind === 'RESISTANCE' ? a.sets : 0),
      0,
    );
    const repeats =
      main.clock.format === 'ROUNDS' ||
      main.clock.format === 'FOR_TIME' ||
      main.clock.format === 'INTERVAL'
        ? main.clock.rounds
        : main.clock.format === 'EMOM'
          ? main.clock.cycles
          : 1;
    if (
      !blueprint.targeted &&
      (modality === 'GYM_STRENGTH' || modality === 'HOME_WORKOUT') &&
      sets * repeats > (beginner ? 16 : 24)
    )
      errors.push(
        issue(
          slot.key,
          'CONTEXTUAL_STRENGTH_VOLUME_EXCESSIVE',
          'SAFETY',
          'VOLUME_EXCESSIVE',
        ),
      );
    // A one-round circuit that would fit twice in its own budget is a token
    // session (a few minutes of work in a 20+ minute slot). Repairable.
    if (
      !blueprint.targeted &&
      (modality === 'GYM_STRENGTH' || modality === 'HOME_WORKOUT') &&
      main.clock.format === 'ROUNDS' &&
      main.clock.rounds === 1 &&
      2 * circuitRoundSeconds(main) <= main.budgetSeconds
    )
      errors.push(
        issue(
          `${slot.key}.main`,
          'CIRCUIT_SINGLE_ROUND_UNDERFILLED',
          'QUALITY',
        ),
      );
    fatiguing.push(
      sets * repeats >= 8 &&
        main.activities.some((a) => a.intensity !== 'LIGHT'),
    );
    // JSON canonicalization can reorder object keys; block order is semantic.
    // Never present recovery before effort or warmup after the main session.
    const orderedPhases = ['warmup', 'main', 'cooldown'] as const;
    const blocks = orderedPhases
      .filter((phase) => slot.phases[phase] !== undefined)
      .map((phase) => {
        const b = authored[phase];
        if (!b) throw new Error('Admitted phase missing');
        const c = clock(b);
        const known =
          c.format === 'SEQUENTIAL' || c.format === 'ROUNDS'
            ? workoutDraftKnownSeconds(b.activities) *
              (c.format === 'ROUNDS' ? c.rounds : 1)
            : c.format === 'EMOM'
              ? c.cycles * b.activities.length * 60
              : c.format === 'INTERVAL'
                ? c.rounds *
                  ((b.activities[0]?.kind === 'TIMED'
                    ? b.activities[0].seconds
                    : 0) +
                    c.recoverySeconds)
                : b.budgetSeconds;
        if (known > b.budgetSeconds)
          errors.push(
            issue(
              `${slot.key}.${phase}`,
              'DOSE_EXCEEDS_AUTHORED_BUDGET',
              'PRESCRIPTION',
              'INVALID_PARAMETER',
              {
                observed: known,
                maximum: b.budgetSeconds,
                unit: 'SECONDS',
                activitySeconds: b.activities.map(workoutDraftActivitySeconds),
                repetitions:
                  c.format === 'EMOM' ? c.cycles : c.format === 'ROUNDS' ? c.rounds : 1,
              },
            ),
          );
        for (const [ai, a] of b.activities.entries()) {
          const path = `${slot.key}.${phase}.activities[${ai}]`;
          const cue = normalize(`${a.name} ${a.instruction}`);
          if (a.kind === 'RESISTANCE') {
            const unilateral =
              /\b(?:unilateral|one arm|one leg|por lado|cada lado|cada perna|cada braco|bulgarian|bulgaro)\b/u.test(
                cue,
              );
            const alternating =
              /\b(?:alternando|alternad[oa]s?|alternating)\b/u.test(cue);
            if (
              (unilateral && a.dose.laterality === 'BILATERAL') ||
              (alternating && a.dose.laterality === 'BILATERAL')
            )
              errors.push(issue(path, 'TEXT_DOSE_LATERALITY_CONTRADICTION'));
            if (
              a.publicIdentity &&
              a.publicIdentity.bodyPosition === 'LYING' &&
              /\b(?:em pe|standing)\b/u.test(cue)
            )
              errors.push(issue(path, 'TEXT_IDENTITY_POSITION_CONTRADICTION'));
          }
        }
        const type =
          phase === 'warmup'
            ? 'WARM_UP'
            : phase === 'cooldown'
              ? 'COOLDOWN'
              : modality === 'GYM_STRENGTH' || modality === 'HOME_WORKOUT'
                ? 'STRENGTH'
                : modality === 'CROSSFIT'
                  ? 'CONDITIONING'
                  : modality === 'MOBILITY'
                    ? 'MOBILITY'
                    : (strategy.requiredBlocks.find(
                        (type) =>
                          ![
                            'WARM_UP',
                            'COOLDOWN',
                            'MOBILITY',
                            'TECHNIQUE',
                          ].includes(type),
                      ) ?? 'CONDITIONING');
        return {
          type,
          title:
            phase === 'warmup'
              ? 'Preparação'
              : phase === 'cooldown'
                ? 'Volta à calma'
                : authored.label,
          clock: c,
          activities: b.activities,
        } as WorkoutPlanDraftV14['sessions'][number]['blocks'][number];
      });
    return {
      weekday: slot.weekday ?? weekdays[i],
      label:
        slot.date && slot.modality
          ? [
              slot.date.split('-').reverse().join('/'),
              datedModalityLabels[slot.modality],
              authored.label,
            ].join(' — ')
          : authored.label,
      blocks,
      progression: [],
    };
  });
  if (
    !blueprint.targeted &&
    signatures.length > 1 &&
    new Set(signatures).size === 1 &&
    (program.weeklyDesign !== 'REPEATED_PRACTICE' ||
      program.weeklyRationale.trim().length < 40)
  )
    errors.push(
      issue(
        'weeklyRationale',
        'IDENTICAL_WEEK_REQUIRES_JUSTIFIED_PRACTICE',
        'QUALITY',
      ),
    );
  if (!blueprint.targeted && beginner) {
    for (let i = 0; i < blueprint.slots.length; i += 1)
      for (let k = i + 1; k < blueprint.slots.length; k += 1) {
        const a = blueprint.slots[i].weekday,
          b = blueprint.slots[k].weekday;
        if (!a || !b || !fatiguing[i] || !fatiguing[k]) continue;
        const gap = Math.abs(weekdays.indexOf(a) - weekdays.indexOf(b));
        const patterns = program.slots[
          blueprint.slots[i].key
        ].main.activities.map((x) => x.movementPattern);
        if (
          (gap === 1 || gap === 6) &&
          program.slots[blueprint.slots[k].key].main.activities.some((x) =>
            patterns.includes(x.movementPattern),
          )
        )
          errors.push(
            issue(
              'slots',
              'CONSECUTIVE_BEGINNER_OVERLAPPING_HARD_SESSIONS',
              'SAFETY',
            ),
          );
      }
  }
  const compileDraft = () =>
    compileWorkoutDraftV14(
      {
        draftVersion: 14,
        modality: strategy.modality,
        objective:
          strategy.objective.status === 'NOT_SET'
            ? 'GENERAL_HEALTH'
            : strategy.objective.value,
        title: program.title,
        sessions,
        progression: [],
        adaptationRules: [
          ...program.adaptationRules,
          program.weeklyRationale,
          ...blueprint.slots.map((s) => program.slots[s.key].recovery),
          (context.training.weeklyFrequency.status === 'INFERRED' &&
          context.resolvedFacts?.weeklyFrequency?.source === 'SAFE_INFERENCE'
            ? `Frequência proposta: ${context.training.weeklyFrequency.value} sessões por semana, conforme os dias que você informou; posso ajustar se quiser. `
            : context.training.weeklyFrequency.status === 'INFERRED' &&
                context.resolvedFacts?.weeklyFrequency?.source ===
                  'CONSERVATIVE_DEFAULT'
              ? `Frequência proposta: ${context.training.weeklyFrequency.value} sessões por semana, um ponto de partida seguro; posso ajustar se quiser. `
              : '') +
            (context.training.sessionDurationMinutes.status === 'INFERRED'
              ? `Duração proposta ajustável: até ${context.training.sessionDurationMinutes.value} minutos; não é um tempo informado por você. `
              : '') +
            'O teto de cada bloco inclui execução e pausas. Não acelere para concluir séries; interrompa ao atingir o teto e reavalie o volume.',
        ],
      },
      context,
      strategy,
      15,
    );
  if (errors.length) {
    // New authored-dose operations retain downstream safety findings alongside
    // representation errors; an ambiguity cannot hide an unsafe prescription.
    // Historical operations retain their original aggregation behavior.
    try {
      compileDraft();
    } catch (error: unknown) {
      if (error instanceof WorkoutDraftCompilationError)
        for (const downstream of error.validation.issues)
          if (
            (options.circuitDosePolicy === 'PRESERVE_AUTHORED_V1' ||
              weeklyProgramRepairAllowed([downstream])) &&
            !errors.some((e) => isDeepStrictEqual(e, downstream))
          )
            errors.push(downstream);
    }
    throw new WorkoutDraftCompilationError(errors);
  }
  const candidate = compileDraft();
  const durationIssues = candidate.sessions.flatMap((session, index) => {
    const slot = blueprint.slots[index];
    const observed = Math.round(session.estimatedDurationMinutes * 60);
    return slot.targetSeconds && observed < slot.targetSeconds - 60
      ? [
          issue(
            slot.key,
            'SESSION_BELOW_REQUESTED_DURATION',
            'PRESCRIPTION',
            'INVALID_PARAMETER',
            {
              observed,
              maximum: slot.targetSeconds,
              unit: 'SECONDS',
            },
          ),
        ]
      : [];
  });
  if (durationIssues.length)
    throw new WorkoutDraftCompilationError(durationIssues);
  // Positional compile keys are mechanical; never expose an invented weekday.
  return {
    ...candidate,
    sessions: candidate.sessions.map((s, i) => {
      if (blueprint.slots[i].weekday) return s;
      const { weekday: omitted, ...unscheduled } = s;
      void omitted;
      return unscheduled;
    }),
  };
}

export type WeeklyFailureClass =
  | 'STRUCTURE'
  | 'TECHNICAL_DECISION'
  | 'MISSING_EVIDENCE'
  | 'UNSAFE';
export function classifyWeeklyFailure(
  i: WorkoutPlanValidationIssue,
): WeeklyFailureClass {
  if (
    [
      'LIMITATION_CONFLICT',
      'INTENSITY_EXCESSIVE',
      'TECHNICAL_MOVEMENT_UNSAFE',
      'VOLUME_EXCESSIVE',
      'ENVIRONMENT_INCOMPATIBLE',
      'MODALITY_MISMATCH',
      'SUBSTITUTION_FUNCTION_MISMATCH',
    ].includes(i.code)
  )
    return 'UNSAFE';
  // Validator issues carry no category; a missing public identity is a
  // representation gap the bounded repair may fill, never a safety finding.
  if (
    i.code === 'PUBLIC_IDENTITY_REQUIRED' ||
    i.code === 'PUBLIC_IDENTITY_INCOMPLETE'
  )
    return 'STRUCTURE';
  // Uncategorized validator text findings: a wording that names unauthorized
  // equipment or running in a WALKING plan. One repair may only REPLACE the
  // proposal; the repaired program is recompiled and fully revalidated, so
  // authorization and modality rules are never widened.
  if (
    i.category === undefined &&
    (i.code === 'UNAUTHORIZED_EQUIPMENT_REFERENCE' ||
      i.code === 'MODALITY_ACTIVITY_CONFLICT')
  )
    return 'TECHNICAL_DECISION';
  if (i.reason === 'UNCONFIRMED_HOME_SUPPORT') return 'TECHNICAL_DECISION'; // replace proposal, never add evidence/authorization
  // A new proposal may replace unavailable equipment with an ALREADY
  // authorized alternative. This does not establish equipment ownership.
  if (
    i.code === 'EQUIPMENT_UNAVAILABLE' &&
    i.reason === 'EQUIPMENT_NOT_CONFIRMED'
  )
    return 'TECHNICAL_DECISION';
  // An unsafe increase stays INVALID. Allow one new technical decision to
  // remove or reduce the proposed progression; the whole plan is recompiled
  // and every original safety limit is enforced again before acceptance.
  if (
    i.code === 'AGGRESSIVE_PROGRESSION' &&
    [
      'SCOPED_INCREASE_EXCEEDS_CAP',
      'PROGRESSION_BASE_OR_DIRECTION_INVALID',
      'PROGRESSION_NEGATIVE_RESULT',
      'SIMULTANEOUS_PROGRESSIONS',
      'OVERLAPPING_SCOPES_OR_VARIABLES',
    ].includes(i.reason ?? '')
  )
    return 'TECHNICAL_DECISION';
  if (
    i.category === 'EVIDENCE' ||
    /UNAUTHORIZED_EXACT|EQUIPMENT_UNAVAILABLE/u.test(i.code)
  )
    return 'MISSING_EVIDENCE';
  if (
    [
      'OVERLAPPING_SCOPES_OR_VARIABLES',
      'SIMULTANEOUS_PROGRESSIONS',
      'PROGRESSION_BASE_OR_DIRECTION_INVALID',
    ].includes(i.reason ?? '')
  )
    return 'TECHNICAL_DECISION';
  if (i.category === 'STRUCTURAL') return 'STRUCTURE';
  if (i.category === 'PRESCRIPTION' || i.category === 'QUALITY')
    return 'TECHNICAL_DECISION';
  return 'UNSAFE';
}
export function weeklyProgramRepairAllowed(
  issues: readonly WorkoutPlanValidationIssue[],
  /** Running is already authorised by a confirmed capacity. Without it, a
   * walk named as a run stays unsafe and is never proposed again. */
  runningConfirmed = false,
): boolean {
  const errors = issues.filter((i) => i.severity === 'ERROR');
  return (
    errors.length > 0 &&
    errors.every(
      (i) =>
        ['STRUCTURE', 'TECHNICAL_DECISION'].includes(
          classifyWeeklyFailure(i),
        ) ||
        isWeeklyVolumeReduction(i) ||
        (runningConfirmed &&
          i.category === undefined &&
          i.code === 'ENDURANCE_MODE_CONFLICT'),
    )
  );
}
/** Excess strength volume stays UNSAFE for reporting, but one bounded repair
 * may only REDUCE it: the repaired program is recompiled and every original
 * safety limit (volume, budget, equipment, limitations) is enforced again. */
export function isWeeklyVolumeReduction(
  i: WorkoutPlanValidationIssue,
): boolean {
  return (
    i.code === 'VOLUME_EXCESSIVE' &&
    i.reason === 'CONTEXTUAL_STRENGTH_VOLUME_EXCESSIVE'
  );
}
/** PROGRESSION_PUBLIC_TEXT_INVALID path s_N_b_M_a_K.progression[i] maps to
 * slots.session_N.<phase>.activities[K-1].progression[i] (b_M counts the
 * present phases in warmup, main, cooldown order). Only the condition is
 * model text; the action is authored by the compiler. */
export const WEEKLY_RUNNING_TEXT_REPAIR_GUIDANCE =
  'Walking text: each entry of repair.publicTextFindings names a field of your program and the running term found in it. Rewrite only those texts without that term, even negated; keep every activity mode WALK and every dose unchanged.';
export const WEEKLY_ENDURANCE_MODE_REPAIR_GUIDANCE =
  'Endurance mode: name, instruction and mode must agree. An activity that asks to run is mode RUN and named "Corrida ..."; one that asks to walk is mode WALK and named "Caminhada ...". For a beginner, split running into stretches of at most 120 s with RPE at most 5, each with a walking recovery at least as long. Keep the session time; never add intensity or distance.';
export const WEEKLY_PROGRESSION_TEXT_REPAIR_GUIDANCE =
  'Progression text: a path s_N_b_M_a_K.progression[i] is slot session_N, block M in warmup/main/cooldown order among the present phases, activity K (1-based). Rewrite only that progression condition as one plain sentence of 3+ words and at most 240 characters using only letters, digits, spaces and , . % ( ) -; no colon, semicolon, slash, quotes or symbols such as ≤ ≥ + ×; do not name equipment, load, pace or heart rate; never tell the user to ignore pain. If no such condition fits, return an empty progression for that activity. Never raise change, volume or intensity.';
export const WEEKLY_VOLUME_REPAIR_GUIDANCE =
  'Volume/budget: in ROUNDS, FOR_TIME and INTERVAL blocks, sets count per round (total sets = sets x rounds). Fix it with sets 1 per activity and 2-3 rounds; never collapse to a single round unless two rounds cannot fit the budget. A circuit reported as CIRCUIT_SINGLE_ROUND_UNDERFILLED is too light: use 2-3 rounds that still fit its budgetSeconds. The main block must still use most of its budgetSeconds (execution and rest included) without exceeding it, and total strength sets must stay within the reported limit. Never add equipment or intensity. Laterality must match the instruction text (alternating => ALTERNATING, each side => PER_SIDE).';

export const WEEKLY_TIME_BUDGET_REPAIR_GUIDANCE =
  'Time budget: each reported phase includes details.observed (the computed seconds), details.maximum (its unchanged budgetSeconds), and activitySeconds (known seconds per activity before repeated rounds). Replace the doses of that reported phase so their COMPLETE sum, including sets, per-side execution, rest and rounds, fits the original budget. For example 180 + 120 = 300 cannot fit a 180-second cooldown; 120 + 60 = 180 can. Do not repeat the rejected numbers, raise budgetSeconds, change the weekly slots, add equipment or intensity, or apply circuit-round advice to SEQUENTIAL preparation/recovery. Count/distance doses have unknown cadence: do not invent a conversion to seconds. Return the complete program for all original checks again.';
