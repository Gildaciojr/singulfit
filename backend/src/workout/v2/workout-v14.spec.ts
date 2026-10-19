import {
  compileWorkoutDraftV14,
  parseWorkoutDraftV14,
  WorkoutDraftCompilationError,
  workoutDraftRepairAllowed,
  workoutDraftContextV14,
} from './workout-v14.compiler';
import {
  V14_SCENARIOS,
  v14Fixture,
  v14Resistance,
} from './workout-v14.fixtures';
import type {
  WorkoutClockV14,
  WorkoutPlanDraftV14,
} from './workout-v14.contract';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import {
  knownDatum,
  routingSnapshot,
} from '../../conversation/tests/conversation-routing.fixtures';
import {
  draftSchemaIssue,
  WORKOUT_DRAFT_V14_SCHEMA,
} from './workout-v14.schema';
import {
  WORKOUT_PLANNING_V2_PROMPT_V13,
  WORKOUT_PLANNING_V2_PROMPT_V14 as WORKOUT_PLANNING_V2_PROMPT,
  workoutSchemaForAuthorizedEquipment,
} from './workout-planning-v2.prompt.definition';
const strategies = new WorkoutPlanningStrategyService();
function compile(
  draft: WorkoutPlanDraftV14,
  scenario: (typeof V14_SCENARIOS)[number] = 'HOME',
) {
  const { context } = v14Fixture(scenario);
  return compileWorkoutDraftV14(draft, context, strategies.build(context, 14));
}
function replaceMain(
  clock: WorkoutClockV14,
  activities = [v14Resistance('Agachamento livre', 'SQUAT', 1)],
) {
  const { draft } = v14Fixture('HOME');
  return {
    ...draft,
    sessions: draft.sessions.map((s) => ({
      ...s,
      blocks: s.blocks.map((b, i) =>
        i === 1 ? { ...b, clock, activities } : b,
      ),
    })),
  };
}
describe('V14 canonical draft -> deterministic V2 -> full validation', () => {
  it.each(V14_SCENARIOS)(
    '%s keeps the effective provider schema closed without adding legacy prescription fields',
    (scenario) => {
      const { context } = v14Fixture(scenario);
      const strategy = strategies.build(context, 14);
      const schema = workoutSchemaForAuthorizedEquipment(
        strategy.authorizedEquipment,
        WORKOUT_PLANNING_V2_PROMPT,
        strategy,
      );
      function verify(value: unknown): void {
        if (Array.isArray(value)) {
          value.forEach(verify);
          return;
        }
        if (!value || typeof value !== 'object') return;
        const node = value as Record<string, unknown>;
        if (node.type === 'object') {
          expect(node.additionalProperties).toBe(false);
          expect(Array.isArray(node.required)).toBe(true);
          expect([...(node.required as string[])].sort()).toEqual(
            Object.keys(node.properties as object).sort(),
          );
        }
        Object.values(node).forEach(verify);
      }
      verify(schema.schema);
      expect(JSON.stringify(schema.schema)).not.toContain('prescription');
    },
  );
  it.each(V14_SCENARIOS)(
    '%s resolves facts and strategy from the same effective request',
    (scenario) => {
      const { context, draft } = v14Fixture(scenario);
      const strategy = strategies.build(context, 14);
      expect(context.resolvedFacts?.modality.value).toBe(draft.modality);
      for (const field of [
        'objective',
        'experience',
        'sessionDurationMinutes',
        'environment',
        'equipment',
        'weeklyFrequency',
        'currentRunningDistanceKm',
        'targetDistanceKm',
      ] as const) {
        const fact = context.training[field];
        expect(context.resolvedFacts?.[field].value).toEqual(
          fact.status === 'NOT_SET' ? null : fact.value,
        );
      }
      expect(strategy.modality).toBe(draft.modality);
      expect(strategy.sessionCount).toBe(3);
      expect(strategy.sessionDurationMinutes).toEqual(
        context.training.sessionDurationMinutes,
      );
    },
  );
  it('uses current explicit values before a conflicting historical profile without rewriting that profile', () => {
    const base = routingSnapshot();
    const snapshot = {
      ...base,
      training: {
        ...base.training,
        experienceLevel: knownDatum('INTERMEDIATE'),
        sessionDurationMinutes: knownDatum(60),
      },
    };
    const before = JSON.stringify(snapshot);
    const context = new WorkoutPlanningContextBuilder().build({
      snapshot,
      artifactType: 'WEEKLY_PLAN',
      modality: 'HOME_WORKOUT',
      referenceDate: new Date('2026-10-16T12:00:00Z'),
      recognizedContext: {
        experience: { status: 'CONFIRMED', value: 'BEGINNER' },
        sessionDurationMinutes: { status: 'CONFIRMED', value: 35 },
      },
    });
    expect(context.training.experience).toEqual({
      status: 'CONFIRMED',
      value: 'BEGINNER',
    });
    expect(context.resolvedFacts?.experience.source).toBe('CURRENT_EXPLICIT');
    expect(context.resolvedFacts?.sessionDurationMinutes.value).toBe(35);
    expect(JSON.stringify(snapshot)).toBe(before);
  });
  it.each([null, 0.3])(
    'admits conservative run/walk bouts with distance %s without treating session volume as continuous capacity',
    (distanceKm) => {
      const { draft } = v14Fixture('RUNNING');
      const run = draft.sessions[0].blocks[1].activities[0];
      if (run.kind !== 'ENDURANCE') throw Error('Fixture');
      const walk = {
        ...run,
        mode: 'WALK' as const,
        name: 'Caminhada de recuperação',
        seconds: 120,
        distanceKm: null,
      };
      const d = {
        ...draft,
        sessions: draft.sessions.map((s) => ({
          ...s,
          blocks: [
            {
              ...s.blocks[1],
              clock: {
                format: 'ROUNDS' as const,
                rounds: 4,
                allocationSeconds: null,
              },
              activities: [{ ...run, seconds: 120, distanceKm }, walk],
            },
          ],
        })),
      };
      expect(() => compile(d, 'RUNNING')).not.toThrow();
      const noRecovery = {
        ...d,
        sessions: d.sessions.map((s) => ({
          ...s,
          blocks: s.blocks.map((b) => ({
            ...b,
            activities: b.activities.filter((a) => a.mode === 'RUN'),
          })),
        })),
      };
      expect(() => compile(noRecovery, 'RUNNING')).toThrow(
        WorkoutDraftCompilationError,
      );
    },
  );
  it('rejects an unbounded time-only run without inventing pace or distance', () => {
    const { draft } = v14Fixture('RUNNING');
    const d = {
      ...draft,
      sessions: draft.sessions.map((s) => ({
        ...s,
        blocks: s.blocks.map((b) => ({
          ...b,
          activities: b.activities.map((a) =>
            a.kind === 'ENDURANCE' && a.mode === 'RUN'
              ? { ...a, distanceKm: null, seconds: 900 }
              : a,
          ),
        })),
      })),
    };
    expect(() => compile(d, 'RUNNING')).toThrow(WorkoutDraftCompilationError);
  });
  it('reuses a confirmed running target as a traced inference and preserves an explicit objective', () => {
    const base = v14Fixture('RUNNING').context;
    const context = {
      ...base,
      training: {
        ...base.training,
        objective: {
          status: 'CONFIRMED' as const,
          value: 'WEIGHT_LOSS' as const,
        },
      },
    };
    const before = JSON.stringify(context);
    const inferred = workoutDraftContextV14(context, false);
    expect(inferred.training.objective).toEqual({
      status: 'INFERRED',
      value: 'COMPLETE_DISTANCE',
    });
    expect(inferred.resolvedFacts?.V14_RUNNING_TARGET_OBJECTIVE.source).toBe(
      'SAFE_INFERENCE',
    );
    expect(workoutDraftContextV14(context, true)).toBe(context);
    expect(JSON.stringify(context)).toBe(before);
  });
  it.each(V14_SCENARIOS)(
    '%s compiles, validates and round-trips without losing doses or calendars',
    (scenario) => {
      const { context, draft } = v14Fixture(scenario);
      const strategy = strategies.build(context, 14);
      const before = JSON.stringify(draft);
      expect(draftSchemaIssue(draft)).toBeNull();
      const candidate = compileWorkoutDraftV14(
        parseWorkoutDraftV14(before),
        context,
        strategy,
      );
      const result = new WorkoutPlanV2Validator().validate(
        candidate,
        context,
        strategy,
        true,
        true,
        true,
        true,
        true,
      );
      expect(result.issues.filter((i) => i.severity === 'ERROR')).toEqual([]);
      expect(candidate.sessions).toHaveLength(3);
      expect(candidate.sessions.map((s) => s.weekday)).toEqual(
        draft.sessions.map((s) => s.weekday),
      );
      expect(
        new WorkoutPlanV2Parser().parse(JSON.stringify(candidate)),
      ).toEqual(candidate);
      expect(compileWorkoutDraftV14(draft, context, strategy)).toEqual(
        candidate,
      );
      expect(JSON.stringify(draft)).toBe(before);
    },
  );
  it('publishes an independent V14 schema without rewriting V13', () => {
    expect(WORKOUT_PLANNING_V2_PROMPT.version).toBe(14);
    expect(WORKOUT_PLANNING_V2_PROMPT_V13.schema.name).toBe(
      'workout_plan_v2_v13',
    );
    expect(WORKOUT_DRAFT_V14_SCHEMA.name).toBe('workout_plan_draft_v14');
  });
  it.each(['activityKey', 'prescription', 'repetitions', 'work'])(
    'rejects redundant/forged %s in draft',
    (key) => {
      const { draft } = v14Fixture('HOME');
      expect(() =>
        parseWorkoutDraftV14(JSON.stringify({ ...draft, [key]: 'forged' })),
      ).toThrow(WorkoutDraftCompilationError);
    },
  );
  it('allows accents in names without asking the model to invent ASCII keys', () => {
    const d = replaceMain({ format: 'SEQUENTIAL', allocationSeconds: 1500 }, [
      v14Resistance('Dobradiça sem carga', 'HINGE'),
    ]);
    const c = compile(d);
    expect(c.sessions[0].blocks[1].activities[0].name).toBe(
      'Dobradiça sem carga',
    );
    expect(c.sessions[0].blocks[1].activities[0].activityKey).toBe(
      's_1_b_2_a_1',
    );
  });
  it.each<WorkoutClockV14>([
    { format: 'ROUNDS', rounds: 3, allocationSeconds: 900 },
    { format: 'EMOM', cycles: 4 },
    { format: 'AMRAP', capSeconds: 900 },
    { format: 'FOR_TIME', rounds: 3, capSeconds: 900 },
  ])('compiles $format without fabricated movement references', (clock) => {
    const c = compile(replaceMain(clock));
    const b = c.sessions[0].blocks[1];
    expect(b.work?.movementActivityKeys).toEqual(
      b.activities.map((a) => a.activityKey),
    );
    if (clock.format === 'EMOM') expect(b.work?.durationSeconds).toBe(240);
    if (clock.format === 'AMRAP') expect(b.work?.rounds).toBeNull();
    if (clock.format === 'FOR_TIME') expect(b.work?.rounds).toBe(3);
  });
  it('computes intervals from work/recovery and preserves total elapsed time', () => {
    const a = v14Fixture('HOME').draft.sessions[0].blocks[0].activities[0];
    const d = replaceMain(
      { format: 'INTERVAL', rounds: 6, recoverySeconds: 20 },
      [{ ...a, kind: 'TIMED', seconds: 40 }],
    );
    const c = compile(d);
    expect(c.sessions[0].blocks[1].work?.durationSeconds).toBe(360);
    expect(c.sessions[0].blocks[1].activities[0]).toMatchObject({
      kind: 'TIMED',
      durationSeconds: 340,
      workSeconds: 40,
      recoverySeconds: 20,
      rounds: 6,
    });
  });
  it('multiplies per-side timed holds and rejects impossible clocks without changing dose', () => {
    const a = v14Resistance('Prancha lateral', 'CORE', 3);
    if (a.kind !== 'RESISTANCE') throw new Error('fixture');
    const d = replaceMain({ format: 'SEQUENTIAL', allocationSeconds: 120 }, [
      {
        ...a,
        dose: {
          unit: 'SECONDS',
          minimum: 30,
          maximum: 30,
          laterality: 'PER_SIDE',
        },
      },
    ]);
    expect(() => compile(d)).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects 1RM without evidence and never normalizes away the unsafe metric', () => {
    const a = v14Resistance('Agachamento livre', 'SQUAT');
    const d = replaceMain({ format: 'SEQUENTIAL', allocationSeconds: 1500 }, [
      {
        ...a,
        kind: 'RESISTANCE',
        sets: 3,
        dose: {
          unit: 'COUNT',
          minimum: 8,
          maximum: 10,
          laterality: 'BILATERAL',
        },
        restSeconds: 60,
        load: {
          kind: 'PERCENT_1RM',
          value: 0.7,
          basis: 'ADJUSTABLE_START',
          referenceId: null,
        },
      },
    ]);
    expect(() => compile(d)).toThrow(WorkoutDraftCompilationError);
    try {
      compile(d);
    } catch (e) {
      if (!(e instanceof WorkoutDraftCompilationError)) throw e;
      expect(workoutDraftRepairAllowed(e.validation.issues)).toBe(false);
    }
  });
  it('protects HOME dependencies for CROSSFIT too', () => {
    const { draft } = v14Fixture('CROSSFIT');
    const d = { ...draft, title: 'Flexão na parede' };
    expect(() => compile(d, 'CROSSFIT')).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects first-session 2.2 km from a confirmed 1 km baseline', () => {
    const { draft } = v14Fixture('RUNNING');
    const d = {
      ...draft,
      sessions: draft.sessions.map((s) => ({
        ...s,
        blocks: s.blocks.map((b) => ({
          ...b,
          activities: b.activities.map((a) =>
            a.kind === 'ENDURANCE' && a.mode === 'RUN'
              ? { ...a, distanceKm: 2.2 }
              : a,
          ),
        })),
      })),
    };
    expect(() => compile(d, 'RUNNING')).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects walking 30 min for 25 min without trimming the prescription', () => {
    const { draft } = v14Fixture('WALKING');
    const d = {
      ...draft,
      sessions: draft.sessions.map((s) => ({
        ...s,
        blocks: s.blocks.map((b, i) =>
          i === 1
            ? {
                ...b,
                clock: {
                  format: 'SEQUENTIAL' as const,
                  allocationSeconds: 1440,
                },
                activities: b.activities.map((a) =>
                  a.kind === 'ENDURANCE' ? { ...a, seconds: 1440 } : a,
                ),
              }
            : b,
        ),
      })),
    };
    expect(() => compile(d, 'WALKING')).toThrow(WorkoutDraftCompilationError);
  });
  it('classifies format errors as repairable without classifying safety as format', () => {
    try {
      parseWorkoutDraftV14('{');
    } catch (e) {
      if (!(e instanceof WorkoutDraftCompilationError)) throw e;
      expect(workoutDraftRepairAllowed(e.validation.issues)).toBe(true);
    }
    expect(
      workoutDraftRepairAllowed([
        { code: 'INTENSITY_EXCESSIVE', severity: 'ERROR', path: '$' },
      ]),
    ).toBe(false);
  });
  it('derives exact sequential seconds once, including fractions of a minute', () => {
    const activity =
      v14Fixture('HOME').draft.sessions[0].blocks[0].activities[0];
    const d = replaceMain({ format: 'SEQUENTIAL', allocationSeconds: null }, [
      { ...activity, kind: 'TIMED', seconds: 90 },
    ]);
    const c = compile(d);
    expect(c.sessions[0].blocks[1].estimatedDurationMinutes).toBe(1.5);
    expect(new WorkoutPlanV2Parser().parse(JSON.stringify(c))).toEqual(c);
  });
  it('distinguishes a weekly set delta from the same delta on a single exercise', () => {
    const { draft } = v14Fixture('HOME');
    const rule = {
      state: 'PROGRESS' as const,
      metric: 'SETS' as const,
      change: 1,
      condition: 'Após tolerância e recuperação adequadas.',
    };
    expect(() => compile({ ...draft, progression: [rule] })).not.toThrow();
    const d = {
      ...draft,
      sessions: draft.sessions.map((s, si) => ({
        ...s,
        blocks: s.blocks.map((b, bi) => ({
          ...b,
          activities: b.activities.map((a, ai) =>
            si === 0 && bi === 1 && ai === 0
              ? { ...a, progression: [rule] }
              : a,
          ),
        })),
      })),
    };
    expect(() => compile(d)).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects unavailable equipment, invalid ranges and fractional repetitions', () => {
    const a = v14Resistance('Agachamento livre', 'SQUAT');
    if (a.kind !== 'RESISTANCE') throw new Error('fixture');
    for (const changed of [
      { ...a, equipment: ['DUMBBELL' as const] },
      { ...a, dose: { ...a.dose, minimum: 12, maximum: 8 } },
      { ...a, dose: { ...a.dose, minimum: 8.5 } },
    ])
      expect(() =>
        compile(
          replaceMain({ format: 'SEQUENTIAL', allocationSeconds: 1500 }, [
            changed,
          ]),
        ),
      ).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects forged references and a redundant exact clock instead of guessing units', () => {
    const { draft } = v14Fixture('HOME');
    const extra = {
      ...draft,
      sessions: draft.sessions.map((s) => ({
        ...s,
        activityReferences: ['missing'],
      })),
    };
    expect(() => parseWorkoutDraftV14(JSON.stringify(extra))).toThrow(
      WorkoutDraftCompilationError,
    );
    const activity = draft.sessions[0].blocks[0].activities[0];
    expect(() =>
      compile(
        replaceMain({ format: 'SEQUENTIAL', allocationSeconds: 5 }, [activity]),
      ),
    ).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects a timed dose exceeding its EMOM slot and a wrong interval activity', () => {
    const a = v14Fixture('HOME').draft.sessions[0].blocks[0].activities[0];
    expect(() =>
      compile(replaceMain({ format: 'EMOM', cycles: 4 }, [a])),
    ).toThrow(WorkoutDraftCompilationError);
    expect(() =>
      compile(
        replaceMain({ format: 'INTERVAL', rounds: 4, recoverySeconds: 20 }),
      ),
    ).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects beginner HIGH/RPE 10 rather than downgrading effort silently', () => {
    const a = v14Resistance('Agachamento livre', 'SQUAT');
    expect(() =>
      compile(
        replaceMain({ format: 'SEQUENTIAL', allocationSeconds: 1500 }, [
          { ...a, intensity: 'HIGH', effort: { kind: 'RPE', value: 10 } },
        ]),
      ),
    ).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects a fabricated adjustable kilogram load even without a 1RM percentage', () => {
    const a = v14Resistance('Agachamento livre', 'SQUAT');
    if (a.kind !== 'RESISTANCE') throw new Error('fixture');
    const draft = replaceMain(
      { format: 'SEQUENTIAL', allocationSeconds: 1500 },
      [
        {
          ...a,
          load: {
            kind: 'LOAD_KG',
            value: 4,
            basis: 'ADJUSTABLE_START',
            referenceId: null,
          },
        },
      ],
    );
    try {
      compile(draft);
      throw new Error('Expected load evidence rejection');
    } catch (error) {
      if (!(error instanceof WorkoutDraftCompilationError)) throw error;
      expect(error.validation.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reason: 'CONFIRMED_LOAD_REFERENCE_REQUIRED',
            category: 'EVIDENCE',
          }),
        ]),
      );
    }
  });
  it('compiles mobility from seconds and preserves its qualitative effort without endurance misuse', () => {
    const { context, draft } = v14Fixture('HOME');
    const modified = {
      ...draft,
      sessions: draft.sessions.map((s) => ({
        ...s,
        blocks: s.blocks.map((b, i) =>
          i === 0
            ? {
                ...b,
                activities: [
                  {
                    ...b.activities[0],
                    kind: 'MOBILITY' as const,
                    movementPattern: 'MOBILITY' as const,
                    name: 'Mobilidade de quadril',
                    seconds: 300,
                    publicIdentity: {
                      plane: 'TRANSVERSE' as const,
                      targetRegion: 'HIPS' as const,
                      bodyPosition: 'STANDING' as const,
                      jointAction: 'ROTATION' as const,
                    },
                  },
                ],
              }
            : b,
        ),
      })),
    };
    const candidate = compile(modified);
    expect(candidate.sessions[0].blocks[0].activities[0]).toMatchObject({
      kind: 'MOBILITY',
      durationSeconds: 300,
      prescription: { execution: null },
      instruction: expect.stringContaining('Intensidade leve'),
    });
    expect(
      new WorkoutPlanV2Validator().validate(
        candidate,
        context,
        strategies.build(context, 14),
        true,
        true,
        true,
        true,
        true,
      ).status,
    ).not.toBe('INVALID');
  });
});
