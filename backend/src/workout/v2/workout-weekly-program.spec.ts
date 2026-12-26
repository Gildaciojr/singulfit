import {
  compileWorkoutWeeklyProgram,
  classifyWeeklyFailure,
  weeklyProgramRepairAllowed,
  weeklyProgramRunningTextFindings,
} from './workout-weekly-program.compiler';
import {
  buildWorkoutWeeklyBlueprint,
  withWeeklyDurationProposal,
  workoutWeeklyProgramSchema,
  workoutWeeklyModelRules,
  resolveWeeklyProgramSchema,
  PROGRESSION_CONDITION_DESCRIPTION,
  type WorkoutWeeklyProgram,
} from './workout-weekly-program.contract';
import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import { V14_SCENARIOS } from './workout-v14.fixtures';
import {
  compileWorkoutDraftV14,
  WorkoutDraftCompilationError,
} from './workout-v14.compiler';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { draftSchemaIssue } from './workout-v14.schema';
import type { WorkoutPlanValidationIssue } from './workout-plan-v2.contract';

function compile(
  program: WorkoutWeeklyProgram,
  scenario: (typeof V14_SCENARIOS)[number] = 'HOME',
) {
  const f = weeklyProgramFixture(scenario);
  const candidate = compileWorkoutWeeklyProgram(
    JSON.stringify(program),
    f.context,
    f.strategy,
    f.blueprint,
  );
  const validation = new WorkoutPlanV2Validator().validate(
    candidate,
    f.context,
    f.strategy,
    true,
    true,
    true,
    true,
    true,
    15,
  );
  if (validation.status === 'INVALID')
    throw new WorkoutDraftCompilationError(validation.issues);
  return candidate;
}
describe('Backend-owned weekly slots V15, no provider', () => {
  it('proposes an adjustable beginner HOME duration without changing known facts or the source profile', () => {
    const f = weeklyProgramFixture('HOME');
    const missing = {
      ...f.context,
      training: {
        ...f.context.training,
        sessionDurationMinutes: { status: 'NOT_SET' as const },
      },
    };
    const result = withWeeklyDurationProposal(missing);
    expect(result.training.sessionDurationMinutes).toEqual({
      status: 'INFERRED',
      value: 20,
    });
    expect(result.resolvedFacts?.sessionDurationMinutes).toMatchObject({
      value: 20,
      status: 'INFERRED',
      source: 'SAFE_INFERENCE',
    });
    expect(missing.training.sessionDurationMinutes).toEqual({
      status: 'NOT_SET',
    });
    expect(withWeeklyDurationProposal(f.context)).toBe(f.context);
    expect(
      withWeeklyDurationProposal({ ...missing, safetySignals: ['ACUTE_PAIN'] }),
    ).toHaveProperty('training.sessionDurationMinutes.status', 'NOT_SET');
    // P0 19/10: unknown experience is planned beginner-conservative.
    expect(
      withWeeklyDurationProposal({
        ...missing,
        training: { ...missing.training, experience: { status: 'NOT_SET' } },
      }),
    ).toHaveProperty('training.sessionDurationMinutes.status', 'INFERRED');
    expect(
      withWeeklyDurationProposal({
        ...missing,
        training: {
          ...missing.training,
          experience: { status: 'CONFIRMED', value: 'INTERMEDIATE' },
        },
      }),
    ).toHaveProperty('training.sessionDurationMinutes.status', 'NOT_SET');
  });
  it.each(V14_SCENARIOS)(
    '%s independently authored program compiles through full validation and public representation',
    (scenario) => {
      const f = weeklyProgramFixture(scenario),
        before = JSON.stringify(f);
      const schema = workoutWeeklyProgramSchema(
        f.blueprint,
        f.context,
        f.strategy,
      );
      expect(
        draftSchemaIssue(f.program, resolveWeeklyProgramSchema(schema)),
      ).toBeNull();
      const result = compile(f.program, scenario);
      const validation = new WorkoutPlanV2Validator().validate(
        result,
        f.context,
        f.strategy,
        true,
        true,
        true,
        true,
        true,
        15,
      );
      expect(validation.issues.filter((i) => i.severity === 'ERROR')).toEqual(
        [],
      );
      expect(result.sessions).toHaveLength(3);
      expect(result.sessions.map((s) => s.weekday)).toEqual(
        f.blueprint.slots.map((s) => s.weekday),
      );
      expect(
        result.sessions.every(
          (s, i) =>
            s.estimatedDurationMinutes * 60 <=
            f.blueprint.slots[i].maximumSeconds,
        ),
      ).toBe(true);
      expect(new WorkoutPlanV2Parser().parse(JSON.stringify(result))).toEqual(
        result,
      );
      expect(JSON.stringify(f)).toBe(before);
    },
  );
  it.each(V14_SCENARIOS)(
    '%s renders phases in execution order even when the durable blueprint keys are sorted',
    (scenario) => {
      const f = weeklyProgramFixture(scenario);
      const canonicalBlueprint = {
        ...f.blueprint,
        slots: f.blueprint.slots.map((slot) => ({
          ...slot,
          phases: Object.fromEntries(
            Object.entries(slot.phases).reverse(),
          ) as typeof slot.phases,
        })),
      };
      const candidate = compileWorkoutWeeklyProgram(
        JSON.stringify(f.program),
        f.context,
        f.strategy,
        canonicalBlueprint,
      );
      for (const session of candidate.sessions) {
        expect(session.blocks).toHaveLength(3);
        expect(session.blocks[0].type).toBe('WARM_UP');
        expect(session.blocks[2].type).toBe('COOLDOWN');
        expect(session.blocks[1].type).not.toBe('WARM_UP');
        expect(session.blocks[1].type).not.toBe('COOLDOWN');
        const projection = new WorkoutPlanV2Formatter().formatSession(session);
        const warmup = projection.indexOf('🔥 *Aquecimento*');
        const cooldown = projection.indexOf('🧘 *Volta à calma*');
        expect(warmup).toBeGreaterThanOrEqual(0);
        expect(cooldown).toBeGreaterThan(warmup);
      }
    },
  );
  it.each(V14_SCENARIOS)(
    '%s schema pins exactly the authorized keys and closes every provider object',
    (scenario) => {
      const f = weeklyProgramFixture(scenario),
        schema = workoutWeeklyProgramSchema(f.blueprint, f.context, f.strategy);
      const visit = (value: unknown): void => {
        if (Array.isArray(value)) return value.forEach(visit);
        if (!value || typeof value !== 'object') return;
        const node = value as Record<string, unknown>;
        if (node.type === 'object') {
          expect(node.additionalProperties).toBe(false);
          expect([...(node.required as string[])].sort()).toEqual(
            Object.keys(node.properties as object).sort(),
          );
        }
        Object.values(node).forEach(visit);
      };
      visit(schema.schema);
      const missing = { ...f.program, slots: { ...f.program.slots } };
      delete missing.slots.session_2;
      expect(() => compile(missing, scenario)).toThrow(
        WorkoutDraftCompilationError,
      );
      const extra = {
        ...f.program,
        slots: { ...f.program.slots, session_4: f.program.slots.session_1 },
      };
      expect(() => compile(extra, scenario)).toThrow(
        WorkoutDraftCompilationError,
      );
      expect(() =>
        compile(
          { ...f.program, modality: 'GYM_STRENGTH' } as WorkoutWeeklyProgram,
          scenario,
        ),
      ).toThrow();
    },
  );
  it('cannot redefine calendar or duration and cannot inflate a phase beyond its fact-bound budget', () => {
    const f = weeklyProgramFixture('WALKING');
    const slot = f.program.slots.session_1;
    expect(() =>
      compile(
        {
          ...f.program,
          slots: {
            ...f.program.slots,
            session_1: { ...slot, main: { ...slot.main, budgetSeconds: 3480 } },
          },
        },
        'WALKING',
      ),
    ).toThrow();
    const changed = {
      ...f.blueprint,
      slots: f.blueprint.slots.map((s) => ({ ...s, maximumSeconds: 9000 })),
    };
    expect(() =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(f.program),
        f.context,
        f.strategy,
        changed,
      ),
    ).toThrow();
  });
  it('rejects contradictory lateral dosing instead of silently doubling repetitions', () => {
    const f = weeklyProgramFixture('GYM_BEGINNER'),
      slot = f.program.slots.session_1;
    const activities = slot.main.activities.map((a, i) =>
      i === 2 && a.kind === 'RESISTANCE'
        ? {
            ...a,
            name: 'Remada unilateral',
            dose: { ...a.dose, laterality: 'BILATERAL' as const },
          }
        : a,
    );
    expect(() =>
      compile(
        {
          ...f.program,
          slots: {
            ...f.program.slots,
            session_1: { ...slot, main: { ...slot.main, activities } },
          },
        },
        'GYM_BEGINNER',
      ),
    ).toThrow(WorkoutDraftCompilationError);
  });
  it('rejects redundant resistance work, excessive volume and hidden exact loads', () => {
    const f = weeklyProgramFixture('GYM_BEGINNER'),
      slot = f.program.slots.session_1;
    for (const activities of [
      [...slot.main.activities, slot.main.activities[0]],
      slot.main.activities.map((a) =>
        a.kind === 'RESISTANCE' ? { ...a, sets: 8 } : a,
      ),
      slot.main.activities.map((a) => ({
        ...a,
        instruction: 'Use exatamente 50 kg hoje.',
      })),
    ])
      expect(() =>
        compile(
          {
            ...f.program,
            slots: {
              ...f.program.slots,
              session_1: { ...slot, main: { ...slot.main, activities } },
            },
          },
          'GYM_BEGINNER',
        ),
      ).toThrow();
  });
  it('rejects unconfirmed HOME supports and load evidence even when JSON is valid', () => {
    const f = weeklyProgramFixture('HOME'),
      slot = f.program.slots.session_1;
    for (const activities of [
      slot.main.activities.map((a) => ({
        ...a,
        instruction: 'Faça a flexão apoiando na parede.',
      })),
      slot.main.activities.map((a) => ({
        ...a,
        equipment: ['BENCH' as const],
      })),
    ])
      expect(() =>
        compile({
          ...f.program,
          slots: {
            ...f.program.slots,
            session_1: { ...slot, main: { ...slot.main, activities } },
          },
        }),
      ).toThrow();
  });
  it('requires executable CrossFit clocks, not a conditioning label on a generic list', () => {
    const f = weeklyProgramFixture('CROSSFIT'),
      slot = f.program.slots.session_1;
    expect(() =>
      compile(
        {
          ...f.program,
          slots: {
            ...f.program.slots,
            session_1: {
              ...slot,
              main: { ...slot.main, clock: { format: 'SEQUENTIAL' } },
            },
          },
        },
        'CROSSFIT',
      ),
    ).toThrow();
  });
  it('admits conservative time-only intervals and rejects unproven continuous runs or hidden pace', () => {
    const f = weeklyProgramFixture('RUNNING'),
      slot = f.program.slots.session_1;
    expect(() => compile(f.program, 'RUNNING')).not.toThrow();
    for (const activities of [
      slot.main.activities.map((a) =>
        a.kind === 'ENDURANCE' && a.mode === 'RUN' ? { ...a, seconds: 900 } : a,
      ),
      slot.main.activities.map((a) =>
        a.kind === 'ENDURANCE' && a.mode === 'RUN'
          ? { ...a, distanceKm: 2.2 }
          : a,
      ),
      slot.main.activities.map((a) => ({
        ...a,
        instruction: 'Mantenha pace de 5 min/km.',
      })),
    ])
      expect(() =>
        compile(
          {
            ...f.program,
            slots: {
              ...f.program.slots,
              session_1: { ...slot, main: { ...slot.main, activities } },
            },
          },
          'RUNNING',
        ),
      ).toThrow();
  });
  it('admits deliberate repeated beginner practice but never fills missing slots or claims automatic variation', () => {
    const f = weeklyProgramFixture('HOME');
    expect(() => compile(f.program)).not.toThrow();
    expect(() => compile({ ...f.program, weeklyDesign: 'VARIED' })).toThrow();
  });
  it('does not invent weekdays when the profile contains no confirmed calendar', () => {
    const f = weeklyProgramFixture('HOME');
    const context = {
      ...f.context,
      training: {
        ...f.context.training,
        scheduledTrainingDays: undefined,
        availableTrainingDays: { status: 'NOT_SET' as const },
      },
    };
    const blueprint = buildWorkoutWeeklyBlueprint(context, f.strategy);
    expect(blueprint.slots.every((s) => s.weekday === null)).toBe(true);
    const result = compileWorkoutWeeklyProgram(
      JSON.stringify(f.program),
      context,
      f.strategy,
      blueprint,
    );
    expect(result.sessions.every((s) => s.weekday === undefined)).toBe(true);
  });
  it('accepts serialized/reordered frozen blueprint on durable recovery, never a changed context', () => {
    const f = weeklyProgramFixture('HOME');
    const reordered = Object.fromEntries(
      Object.entries(
        JSON.parse(JSON.stringify(f.blueprint)) as typeof f.blueprint,
      ).reverse(),
    ) as unknown as typeof f.blueprint;
    expect(() =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(f.program),
        f.context,
        f.strategy,
        reordered,
      ),
    ).not.toThrow();
  });
  it('classifies bounded repair without accepting unsafe or evidence-dependent candidates', () => {
    const i = (
      category: WorkoutPlanValidationIssue['category'],
      reason: string,
      code: WorkoutPlanValidationIssue['code'] = 'INVALID_PARAMETER',
    ): WorkoutPlanValidationIssue => ({
      severity: 'ERROR',
      path: '$',
      category,
      reason,
      code,
    });
    expect(classifyWeeklyFailure(i('STRUCTURAL', 'OBJECT_REQUIRED'))).toBe(
      'STRUCTURE',
    );
    expect(
      weeklyProgramRepairAllowed([
        i('PRESCRIPTION', 'TEXT_DOSE_LATERALITY_CONTRADICTION'),
      ]),
    ).toBe(true);
    expect(
      weeklyProgramRepairAllowed([
        i(
          'EVIDENCE',
          'UNCONFIRMED_HOME_SUPPORT',
          'UNAUTHORIZED_EQUIPMENT_REFERENCE',
        ),
      ]),
    ).toBe(true);
    expect(
      weeklyProgramRepairAllowed([
        i('EVIDENCE', 'ONE_RM_REFERENCE_REQUIRED', 'UNAUTHORIZED_EXACT_LOAD'),
      ]),
    ).toBe(false);
    // The unsafe ORIGINAL is still rejected. Only a completely revalidated
    // replacement can advance, and at most one repair is allowed by AIService.
    expect(
      weeklyProgramRepairAllowed([
        i('SAFETY', 'SCOPED_INCREASE_EXCEEDS_CAP', 'AGGRESSIVE_PROGRESSION'),
      ]),
    ).toBe(true);
    expect(
      weeklyProgramRepairAllowed([
        i('EVIDENCE', 'EQUIPMENT_NOT_CONFIRMED', 'EQUIPMENT_UNAVAILABLE'),
      ]),
    ).toBe(true);
    expect(
      weeklyProgramRepairAllowed([
        i('SAFETY', 'PROGRESSION_NEGATIVE_RESULT', 'AGGRESSIVE_PROGRESSION'),
      ]),
    ).toBe(true);
    expect(
      weeklyProgramRepairAllowed([
        i(
          'SAFETY',
          'PROGRESSION_BASE_OR_DIRECTION_INVALID',
          'AGGRESSIVE_PROGRESSION',
        ),
      ]),
    ).toBe(true);
    expect(
      weeklyProgramRepairAllowed([
        i('SAFETY', 'BEGINNER_EFFORT_EXCEEDS_ENVELOPE', 'INTENSITY_EXCESSIVE'),
      ]),
    ).toBe(false);
    expect(
      weeklyProgramRepairAllowed([
        i('EVIDENCE', 'EQUIPMENT_NOT_CONFIRMED', 'EQUIPMENT_UNAVAILABLE'),
        i('EVIDENCE', 'ONE_RM_REFERENCE_REQUIRED', 'UNAUTHORIZED_EXACT_LOAD'),
      ]),
    ).toBe(false);
    expect(
      weeklyProgramRepairAllowed([
        i('STRUCTURAL', 'DANGEROUS', 'TECHNICAL_MOVEMENT_UNSAFE'),
      ]),
    ).toBe(false);
    expect(weeklyProgramRepairAllowed([i(undefined, 'UNKNOWN')])).toBe(false);
  });
  it('distinguishes a negative running instruction from an affirmative instruction in the same sentence', () => {
    const f = weeklyProgramFixture('WALKING'),
      slot = f.program.slots.session_1;
    expect(() => compile(f.program, 'WALKING')).not.toThrow();
    const activities = slot.main.activities.map((a) => ({
      ...a,
      instruction: 'Sem corrida, corra por dez minutos depois.',
    }));
    expect(() =>
      compile(
        {
          ...f.program,
          slots: {
            ...f.program.slots,
            session_1: { ...slot, main: { ...slot.main, activities } },
          },
        },
        'WALKING',
      ),
    ).toThrow();
  });
  it('allows an imaginary box cue but still rejects a real support in the same proposal', () => {
    const f = weeklyProgramFixture('HOME'),
      slot = f.program.slots.session_1;
    const replace = (instruction: string) => ({
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: slot.main.activities.map((a, i) =>
              i === 0 ? { ...a, instruction } : a,
            ),
          },
        },
      },
    });
    expect(() =>
      compile(
        replace(
          'Agache para uma caixa imaginária, sem qualquer apoio externo.',
        ),
      ),
    ).not.toThrow();
    expect(() =>
      compile(replace('Agache para uma caixa imaginária e apoie na cadeira.')),
    ).toThrow();
  });
  it('derives the conditional progression percentage from the actual exercise dose', () => {
    const f = weeklyProgramFixture('HOME'),
      slot = f.program.slots.session_1;
    const activities = slot.main.activities.map((a, i) =>
      i === 0
        ? {
            ...a,
            progression: [
              {
                state: 'PROGRESS' as const,
                metric: 'REPETITIONS' as const,
                change: 1,
                condition:
                  'Somente após completar a semana sem dor, com técnica estável e recuperação adequada.',
              },
            ],
          }
        : a,
    );
    const result = compile({
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: { ...slot, main: { ...slot.main, activities } },
      },
    });
    expect(result.progression).toHaveLength(1);
    expect(result.progression[0].maximumChangePercent).toBe(6.25);
    expect(result.progression[0].actionCode).toContain('base atual 16');
  });
  it('binds only an explicitly requested A/B/C split and rejects missing muscle coverage in a slot', () => {
    const f = weeklyProgramFixture('GYM_SPLIT');
    const request =
      'Monte três sessões: A peito e tríceps; B costas e bíceps; C pernas.';
    const blueprint = buildWorkoutWeeklyBlueprint(
      f.context,
      f.strategy,
      request,
    );
    expect(blueprint.slots.map((s) => s.focus)).toEqual([
      ['CHEST', 'TRICEPS'],
      ['BACK', 'BICEPS'],
      ['LEGS'],
    ]);
    expect(() =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(f.program),
        f.context,
        f.strategy,
        blueprint,
        request,
      ),
    ).not.toThrow();
    const swapped = {
      ...f.program,
      slots: { ...f.program.slots, session_1: f.program.slots.session_3 },
    };
    expect(() =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(swapped),
        f.context,
        f.strategy,
        blueprint,
        request,
      ),
    ).toThrow();
    expect(
      buildWorkoutWeeklyBlueprint(
        f.context,
        f.strategy,
        'Monte meu treino para hipertrofia.',
      ).slots.every((s) => s.focus.length === 0),
    ).toBe(true);
  });
  it('keeps schema references local and preserves strict validation through expansion', () => {
    const f = weeklyProgramFixture('HOME'),
      schema = workoutWeeklyProgramSchema(f.blueprint, f.context, f.strategy);
    expect(JSON.stringify(schema.schema)).toContain('#/$defs/main');
    const invalid = {
      ...schema,
      schema: {
        ...schema.schema,
        properties: { invalid: { $ref: 'https://invalid.example/schema' } },
      },
    };
    expect(() => resolveWeeklyProgramSchema(invalid)).toThrow(
      'WEEKLY_SCHEMA_REFERENCE_INVALID',
    );
    const slot = f.program.slots.session_1;
    const missingDose = {
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: { ...slot, main: { ...slot.main, budgetSeconds: null } },
      },
    };
    expect(
      draftSchemaIssue(missingDose, resolveWeeklyProgramSchema(schema)),
    ).not.toBeNull();
  });
  // Battery 21/10: gym_hypertrophy rejected with PUBLIC_IDENTITY_REQUIRED and
  // no repair, because the schema allowed a null identity the validator refuses.
  it('requires publicIdentity wherever the validator does and lets the repair fix it', () => {
    const f = weeklyProgramFixture('HOME'),
      schema = resolveWeeklyProgramSchema(
        workoutWeeklyProgramSchema(f.blueprint, f.context, f.strategy),
      );
    const slot = f.program.slots.session_1;
    const warmup = slot.warmup;
    if (!warmup) throw new Error('fixture warmup missing');
    const withWarmup = (activity: (typeof warmup.activities)[number]) => ({
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          warmup: { ...warmup, activities: [activity] },
        },
      },
    });
    const [timed] = warmup.activities;
    const [resistance] = slot.main.activities;
    expect(draftSchemaIssue(f.program, schema)).toBeNull();
    // Executable TIMED locomotion keeps the validator exemption.
    expect(
      draftSchemaIssue(withWarmup({ ...timed, publicIdentity: null }), schema),
    ).toBeNull();
    expect(
      draftSchemaIssue(
        withWarmup({
          ...timed,
          movementPattern: 'MOBILITY',
          publicIdentity: null,
        }),
        schema,
      ),
    ).not.toBeNull();
    expect(
      draftSchemaIssue(
        withWarmup({ ...timed, movementPattern: 'MOBILITY' }),
        schema,
      ),
    ).toBeNull();
    expect(
      draftSchemaIssue(
        {
          ...f.program,
          slots: {
            ...f.program.slots,
            session_1: {
              ...slot,
              main: {
                ...slot.main,
                activities: [{ ...resistance, publicIdentity: null }],
              },
            },
          },
        },
        schema,
      ),
    ).not.toBeNull();
    for (const code of [
      'PUBLIC_IDENTITY_REQUIRED',
      'PUBLIC_IDENTITY_INCOMPLETE',
    ] as const) {
      const issue: WorkoutPlanValidationIssue = {
        code,
        severity: 'ERROR',
        path: 'activity',
      };
      expect(classifyWeeklyFailure(issue)).toBe('STRUCTURE');
      expect(weeklyProgramRepairAllowed([issue])).toBe(true);
    }
    // Safety findings without a category stay non-repairable.
    const unsafe: WorkoutPlanValidationIssue = {
      code: 'INTENSITY_EXCESSIVE',
      severity: 'ERROR',
      path: 'activity',
    };
    expect(weeklyProgramRepairAllowed([unsafe])).toBe(false);
  });
  // Battery 21/10 rerun: walking (MODALITY_ACTIVITY_CONFLICT) and crossfit
  // (UNAUTHORIZED_EQUIPMENT_REFERENCE) came from the validator without a
  // category, were classified UNSAFE and never reached the bounded repair.
  it('lets one repair replace uncategorized equipment/modality wording, never safety', () => {
    for (const code of [
      'UNAUTHORIZED_EQUIPMENT_REFERENCE',
      'MODALITY_ACTIVITY_CONFLICT',
    ] as const) {
      const issue: WorkoutPlanValidationIssue = {
        code,
        severity: 'ERROR',
        path: 's_1_b_2_a_1',
      };
      expect(classifyWeeklyFailure(issue)).toBe('TECHNICAL_DECISION');
      expect(weeklyProgramRepairAllowed([issue])).toBe(true);
      // Mixed with a real safety finding the whole set stays non-repairable.
      expect(
        weeklyProgramRepairAllowed([
          issue,
          { code: 'LIMITATION_CONFLICT', severity: 'ERROR', path: 'x' },
        ]),
      ).toBe(false);
    }
    // Categorized variants keep their existing classification.
    expect(
      classifyWeeklyFailure({
        code: 'UNAUTHORIZED_EQUIPMENT_REFERENCE',
        severity: 'ERROR',
        path: 'x',
        category: 'EVIDENCE',
        reason: 'OTHER',
      }),
    ).toBe('MISSING_EVIDENCE');
  });
  // Battery 21/10 rerun: crossfit/home sent sets 3 inside ROUNDS (compiler
  // CIRCUIT_DOSE_IS_PER_ROUND). The schema now explains the per-round dose
  // and the EMOM cycle unit; admission itself is unchanged.
  it('documents the per-round dose and EMOM cycles in the V15 schema only', () => {
    const describedSets = (scenario: 'HOME' | 'CROSSFIT', phase: string) => {
      const f = weeklyProgramFixture(scenario);
      const schema = workoutWeeklyProgramSchema(
        f.blueprint,
        f.context,
        f.strategy,
      );
      const defs = schema.schema.$defs as Record<
        string,
        { properties: Record<string, { items: { anyOf: unknown[] } }> }
      >;
      return JSON.stringify(defs[phase].properties.activities.items.anyOf);
    };
    expect(describedSets('HOME', 'main')).toContain('a dose é por rodada');
    expect(describedSets('CROSSFIT', 'main')).toContain('a dose é por rodada');
    // Warm-up has only SEQUENTIAL clocks and no resistance: no description.
    expect(describedSets('HOME', 'warmup')).not.toContain('por rodada');
    const crossfit = weeklyProgramFixture('CROSSFIT');
    expect(
      JSON.stringify(
        workoutWeeklyProgramSchema(
          crossfit.blueprint,
          crossfit.context,
          crossfit.strategy,
        ).schema,
      ),
    ).toContain('1 minuto por atividade');
    // Admission is unchanged: the QA program still compiles and validates.
    expect(() => compile(crossfit.program, 'CROSSFIT')).not.toThrow();
  });
  // Battery 21/10: gym_knee rejected 18x INTENSITY_EXCESSIVE because the
  // schema let RPE 6-7 / RIR 2 through a limited context the compiler refuses.
  it('bounds effort in a limited context exactly like the compiler envelope', () => {
    const f = weeklyProgramFixture('HOME');
    // Only the activity under test carries an effort.
    type Block = NonNullable<WorkoutWeeklyProgram['slots'][string]['warmup']>;
    const calm = (b: Block): Block => ({
      ...b,
      activities: b.activities.map((a) => ({ ...a, effort: null })),
    });
    const neutral: WorkoutWeeklyProgram['slots'] = Object.fromEntries(
      Object.entries(f.program.slots).map(([key, s]) => [
        key,
        {
          ...s,
          main: calm(s.main),
          ...(s.warmup ? { warmup: calm(s.warmup) } : {}),
          ...(s.cooldown ? { cooldown: calm(s.cooldown) } : {}),
        },
      ]),
    );
    const slot = neutral.session_1;
    const warmup = slot.warmup;
    if (!warmup) throw new Error('fixture warmup missing');
    const [timed] = warmup.activities;
    const withEffort = (effort: (typeof timed)['effort']) => ({
      ...f.program,
      slots: {
        ...neutral,
        session_1: {
          ...slot,
          warmup: { ...warmup, activities: [{ ...timed, effort }] },
        },
      },
    });
    const schemaFor = (context: typeof f.context) =>
      resolveWeeklyProgramSchema(
        workoutWeeklyProgramSchema(f.blueprint, context, f.strategy),
      );
    const limited = schemaFor({ ...f.context, safetySignals: ['ACUTE_PAIN'] });
    const free = schemaFor(f.context);
    for (const effort of [
      { kind: 'RPE', value: 6 },
      { kind: 'RIR', value: 3 },
    ] as const) {
      expect(draftSchemaIssue(withEffort(effort), limited)).not.toBeNull();
      expect(draftSchemaIssue(withEffort(effort), free)).toBeNull();
    }
    for (const effort of [
      { kind: 'RPE', value: 5 },
      { kind: 'RIR', value: 4 },
      null,
    ] as const)
      expect(draftSchemaIssue(withEffort(effort), limited)).toBeNull();
  });
  // Battery 21/10 (6439be9): walking rejected with MODALITY_ACTIVITY_CONFLICT
  // at modality.publicText. Engine templates are clean (offline replay); the
  // model wrote legitimate negations the V15 filter did not recognize.
  describe('walking public text negations', () => {
    const f = weeklyProgramFixture('WALKING');
    const slot = f.program.slots.session_1;
    const withText = (text: string): WorkoutWeeklyProgram => ({
      ...f.program,
      title: `Semana de caminhada. ${text}`,
      weeklyRationale: `${f.program.weeklyRationale} ${text}`,
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: slot.main.activities.map((a) => ({
              ...a,
              instruction: `${a.instruction} ${text}`,
            })),
          },
        },
      },
    });
    const conflict = (text: string) => {
      try {
        compile(withText(text), 'WALKING');
        return false;
      } catch (error: unknown) {
        if (!(error instanceof WorkoutDraftCompilationError)) throw error;
        return error.validation.issues.some(
          (i) => i.code === 'MODALITY_ACTIVITY_CONFLICT',
        );
      }
    };
    it.each([
      'Caminhada, não é corrida.',
      'Nada de corrida nesta fase.',
      'Sem precisar correr.',
      'Caminhe em vez de correr.',
      'Ao invés de correr, caminhe.',
      'Você não precisa correr.',
      'Não é preciso correr para progredir.',
      'Sem corrida nem trote.',
      'Caminhada no lugar de corrida.',
      // Battery 21/10 (c077b45): walking adaptationRules[3], term "corrida".
      'Não introduzir corrida nesta modalidade sem autorização explícita.',
      'Nunca inclua trote nesta fase.',
      'Sem adicionar corrida.',
      'Não prescrever nenhum tipo de corrida.',
      'Não incluir trechos de trote nesta semana.',
      'Nunca programe tiros de corrida.',
      'Não usar corrida como progressão.',
      'Não propor corrida sem autorização explícita.',
      'Não realizar corrida; caminhe.',
      // Battery 21/10 (1cb5d86): clause-level negations found in walking.
      'Caminhe sem correr.',
      'Alterne trechos leves, mantendo a técnica e sem virar uma passada de corrida.',
      'Não transforme o bloco em uma passada de corrida',
      'Favorece a aderência, sem inventar corrida ou exigir variação desnecessária.',
    ])('admits the legitimate negation %p', (text) => {
      expect(conflict(text)).toBe(false);
    });
    it.each([
      'Semana de caminhada e corrida.',
      'Não é só caminhada: inclua um trote leve.',
      'Evite correr muito.',
      'Você não precisa correr rápido.',
      'Nem que seja um trote leve, acelere no final.',
      'Caminhada, não corrida; depois faça um minuto de trote.',
      'Em vez de caminhar, corra cinco minutos.',
      'Introduzir corrida.',
      'Incluir trote no final.',
      'Adicionar corrida leve.',
      'Introduzir corrida sem autorização.',
      'Não evite corrida.',
      'Nunca evite trote.',
      'Não fique sem corrida.',
      'Não precisa correr, mas inclua trote.',
      'Não introduzir caminhada, mas incluir trote.',
      'Não reduzir o ritmo e depois incluir corrida.',
      'Não incluir aquecimento, introduzir corrida.',
      'Não usar fone durante a corrida.',
      // A negation never reaches a coordinated new action.
      'Sem dor e com trote leve.',
      'Não corra hoje e corra amanhã.',
      'Sem pressa ou trote no final.',
      'Não deixe de correr.',
      'Não pare de correr.',
      'Não caminhe; corra.',
      // A negation never reaches a purpose clause ("para correr").
      'Sem pressa para correr cinco minutos.',
      'Sem dor pra correr no final.',
      'Sem parar para trote leve.',
      'Não use pausas longas até correr.',
    ])('still rejects running prescribed in %p', (text) => {
      expect(conflict(text)).toBe(true);
    });
    it('still rejects a structured RUN bout regardless of the wording', () => {
      const run = {
        ...f.program,
        slots: {
          ...f.program.slots,
          session_1: {
            ...slot,
            main: {
              ...slot.main,
              activities: slot.main.activities.map((a) =>
                a.kind === 'ENDURANCE'
                  ? {
                      ...a,
                      mode: 'RUN' as const,
                      instruction: 'Caminhada, não é corrida.',
                    }
                  : a,
              ),
            },
          },
        },
      };
      expect(() => compile(run, 'WALKING')).toThrow();
    });
  });
  // Battery 21/10 (6439be9): crossfit kept sets 3 inside ROUNDS after the
  // bounded repair -> CIRCUIT_DOSE_IS_PER_ROUND, DOSE_EXCEEDS_AUTHORED_BUDGET,
  // KNOWN_DOSE_EXCEEDS_ALLOCATION and SEQUENTIAL_DOSE_EXCEEDS_SHARED_CLOCK.
  describe('per-round dose normalization', () => {
    type Main = WorkoutWeeklyProgram['slots'][string]['main'];
    const crossfit = weeklyProgramFixture('CROSSFIT');
    const everyMain = (
      f: ReturnType<typeof weeklyProgramFixture>,
      change: (main: Main) => Main,
    ): WorkoutWeeklyProgram => ({
      ...f.program,
      slots: Object.fromEntries(
        Object.entries(f.program.slots).map(([key, slot]) => [
          key,
          { ...slot, main: change(slot.main) },
        ]),
      ),
    });
    // Shape of the rejected repair: 3 resistance activities, sets 3, 90 s rest.
    const failedDraft = (clock: Main['clock']) =>
      everyMain(crossfit, (main) => ({
        ...main,
        clock,
        activities: main.activities.map((a) =>
          a.kind === 'RESISTANCE' ? { ...a, sets: 3, restSeconds: 90 } : a,
        ),
      }));
    const reasons = (run: () => unknown): string[] => {
      try {
        run();
        return [];
      } catch (error: unknown) {
        if (!(error instanceof WorkoutDraftCompilationError)) throw error;
        return error.validation.issues.map((i) => i.reason ?? i.code);
      }
    };
    it('requests repair when the EMOM clock leaves most of the session unused', () => {
      const short = failedDraft({ format: 'EMOM', cycles: 4 });
      expect(reasons(() => compile(short, 'CROSSFIT'))).toContain('SESSION_BELOW_REQUESTED_DURATION');
    });
    it.each([
      [{ format: 'ROUNDS', rounds: 3 }, 3],
      [{ format: 'AMRAP' }, null],
      [{ format: 'EMOM', cycles: 7 }, 21],
    ] as const)(
      'admits %j with one set per round and the authored per-round dose',
      (clock, rounds) => {
        const candidate = compile(failedDraft(clock), 'CROSSFIT');
        for (const session of candidate.sessions) {
          const main = session.blocks.find((b) => b.work !== null);
          expect(main?.work?.format).toBe(clock.format);
          expect(main?.work?.rounds).toBe(rounds);
          for (const a of main?.activities ?? []) {
            expect(a.kind).toBe('STRENGTH');
            if (a.kind !== 'STRENGTH') continue;
            expect(a.sets).toBe(1);
            expect(a.prescription?.execution).toMatchObject({
              kind: 'COUNT',
              minimum: 8,
              maximum: 12,
            });
          }
        }
      },
    );
    it('keeps the rule at the V14 admission boundary and never mutates the input', () => {
      const draft = failedDraft({ format: 'ROUNDS', rounds: 3 });
      const snapshot = JSON.stringify(draft);
      compile(draft, 'CROSSFIT');
      expect(JSON.stringify(draft)).toBe(snapshot);
      // Typed V14 callers are not normalized: sets 3 in ROUNDS still fails.
      const v14 = crossfit;
      expect(
        reasons(() =>
          compileWorkoutDraftV14(
            {
              draftVersion: 14,
              modality: v14.strategy.modality,
              objective:
                v14.strategy.objective.status === 'NOT_SET'
                  ? 'GENERAL_HEALTH'
                  : v14.strategy.objective.value,
              title: 'QA',
              sessions: Object.values(draft.slots).map((slot, i) => ({
                weekday: v14.blueprint.slots[i].weekday ?? 'MONDAY',
                label: slot.label,
                blocks: [
                  {
                    type: 'CONDITIONING',
                    title: slot.label,
                    clock: {
                      format: 'ROUNDS',
                      rounds: 3,
                      allocationSeconds: 1080,
                    },
                    activities: slot.main.activities,
                  },
                ],
                progression: [],
              })),
              progression: [],
              adaptationRules: ['Reavalie após recuperação adequada.'],
            },
            v14.context,
            v14.strategy,
            15,
          ),
        ),
      ).toContain('CIRCUIT_DOSE_IS_PER_ROUND');
    });
    it('leaves SEQUENTIAL sets intact', () => {
      const home = weeklyProgramFixture('HOME');
      const candidate = compile(home.program, 'HOME');
      const sets = candidate.sessions.flatMap((s) =>
        s.blocks.flatMap((b) =>
          b.activities.flatMap((a) => (a.kind === 'STRENGTH' ? [a.sets] : [])),
        ),
      );
      expect(sets.length).toBeGreaterThan(0);
      expect(sets.every((n) => n === 2)).toBe(true);
    });
    it('still rejects a per-round dose that exceeds the budget after normalization', () => {
      const long = everyMain(crossfit, (main) => ({
        ...main,
        clock: { format: 'ROUNDS', rounds: 3 },
        activities: main.activities.map((a) =>
          a.kind === 'RESISTANCE'
            ? {
                ...a,
                sets: 3,
                dose: {
                  ...a.dose,
                  unit: 'SECONDS',
                  minimum: 150,
                  maximum: 150,
                },
              }
            : a,
        ),
      }));
      // 3 activities x 150 s x 3 rounds = 1350 s > 1080 s budget.
      expect(reasons(() => compile(long, 'CROSSFIT'))).toContain(
        'DOSE_EXCEEDS_AUTHORED_BUDGET',
      );
    });
    it('keeps the strength volume cap on SEQUENTIAL sets and on rounds', () => {
      const home = weeklyProgramFixture('HOME');
      const sequential = everyMain(home, (main) => ({
        ...main,
        activities: main.activities.map((a) =>
          a.kind === 'RESISTANCE' ? { ...a, sets: 7 } : a,
        ),
      }));
      expect(reasons(() => compile(sequential, 'HOME'))).toContain(
        'CONTEXTUAL_STRENGTH_VOLUME_EXCESSIVE',
      );
      // One set per round still counts every round: 4 x 1 x 7 > cap.
      const rounds = everyMain(home, (main) => ({
        ...main,
        clock: { format: 'ROUNDS', rounds: 7 },
        activities: main.activities.map((a) =>
          a.kind === 'RESISTANCE' ? { ...a, sets: 3 } : a,
        ),
      }));
      expect(reasons(() => compile(rounds, 'HOME'))).toContain(
        'CONTEXTUAL_STRENGTH_VOLUME_EXCESSIVE',
      );
    });
    it('never hides unauthorized equipment or a beginner effort excess', () => {
      const unauthorized = (
        ['BARBELL', 'MACHINE', 'CABLE', 'TREADMILL'] as const
      ).find((e) => !crossfit.strategy.authorizedEquipment.includes(e));
      expect(unauthorized).toBeDefined();
      if (!unauthorized) return;
      const withEquipment = everyMain(crossfit, (main) => ({
        ...main,
        clock: { format: 'ROUNDS', rounds: 3 },
        activities: main.activities.map((a, i) =>
          i === 0 && a.kind === 'RESISTANCE'
            ? { ...a, sets: 3, equipment: [unauthorized] }
            : a,
        ),
      }));
      expect(() => compile(withEquipment, 'CROSSFIT')).toThrow();
      const beginner = weeklyProgramFixture('GYM_BEGINNER');
      const hard = everyMain(beginner, (main) => ({
        ...main,
        clock: { format: 'ROUNDS', rounds: 2 },
        activities: main.activities.map((a) =>
          a.kind === 'RESISTANCE'
            ? { ...a, sets: 3, intensity: 'HIGH' as const }
            : a,
        ),
      }));
      expect(() => compile(hard, 'GYM_BEGINNER')).toThrow();
    });
  });
  // Battery 21/10 (635a094): crossfit failed only PROGRESSION_PUBLIC_TEXT_INVALID
  // at s_1_b_2_a_1.progression[0], before and after the repair. The action is
  // compiler-authored and always projects; the model condition did not.
  describe('progression condition public text', () => {
    const f = weeklyProgramFixture('CROSSFIT');
    const slot = f.program.slots.session_1;
    const withCondition = (condition: string): WorkoutWeeklyProgram => ({
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: slot.main.activities.map((a, i) =>
              i === 0
                ? {
                    ...a,
                    progression: [
                      {
                        state: 'MAINTAIN' as const,
                        metric: 'REPETITIONS' as const,
                        change: 0,
                        condition,
                      },
                    ],
                  }
                : a,
            ),
          },
        },
      },
    });
    const issues = (program: WorkoutWeeklyProgram) => {
      try {
        compile(program, 'CROSSFIT');
        return [];
      } catch (error: unknown) {
        if (!(error instanceof WorkoutDraftCompilationError)) throw error;
        return error.validation.issues;
      }
    };
    it.each([
      'Se completar as rodadas com RPE ≤ 6 e sem dor',
      'Se completar 3/3 rodadas sem dor',
      'Se completar as rodadas com técnica estável: aumente.',
      'Se completar as rodadas sem dor; mantenha a técnica',
    ])('reports the failing condition %p at the battery path', (condition) => {
      expect(issues(withCondition(condition))).toContainEqual(
        expect.objectContaining({
          path: 's_1_b_2_a_1.progression[0]',
          reason: 'PROGRESSION_PUBLIC_TEXT_INVALID',
        }),
      );
    });
    it('admits a condition written as the schema describes', () => {
      expect(
        issues(
          withCondition(
            'Após duas sessões completas sem dor e com boa técnica.',
          ),
        ),
      ).toEqual([]);
    });
    it('still rejects unauthorized equipment named in the condition', () => {
      expect(f.strategy.authorizedEquipment).not.toContain('BARBELL');
      expect(
        issues(withCondition('Se o agachamento com barra ficar fácil')),
      ).toContainEqual(
        expect.objectContaining({ reason: 'PROGRESSION_PUBLIC_TEXT_INVALID' }),
      );
    });
    it('describes and bounds the main progression condition in the V15 schema', () => {
      const schema = workoutWeeklyProgramSchema(
        f.blueprint,
        f.context,
        f.strategy,
      );
      const defs = schema.schema.$defs as Record<string, unknown>;
      expect(JSON.stringify(defs.main)).toContain(
        JSON.stringify(PROGRESSION_CONDITION_DESCRIPTION),
      );
      expect(JSON.stringify(defs.main)).toContain('"maxLength":240');
      // Warm-up admits no progression: nothing to describe.
      expect(JSON.stringify(defs.warmup)).not.toContain(
        PROGRESSION_CONDITION_DESCRIPTION,
      );
      const resolved = resolveWeeklyProgramSchema(schema);
      expect(
        draftSchemaIssue(withCondition('Após duas sessões sem dor.'), resolved),
      ).toBeNull();
      expect(
        draftSchemaIssue(
          withCondition(`Após ${'duas sessões sem dor '.repeat(12)}`),
          resolved,
        ),
      ).not.toBeNull();
    });
  });
  // Battery 21/10 (635a094): walking kept MODALITY_ACTIVITY_CONFLICT at
  // modality.publicText (no category, reason or field) through the repair.
  describe('walking running-text findings for the repair', () => {
    const f = weeklyProgramFixture('WALKING');
    const slot = f.program.slots.session_1;
    const dirty: WorkoutWeeklyProgram = {
      ...f.program,
      title: 'Semana de caminhada e corrida',
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          recovery: 'Descanse; um trote leve ajuda na recuperação.',
          main: {
            ...slot.main,
            activities: slot.main.activities.map((a) => ({
              ...a,
              instruction: 'Caminhe e, no fim, corra dois minutos.',
              alerts: ['Caminhada, não é corrida.'],
            })),
          },
        },
      },
    };
    it('names each field and the term the validator matched', () => {
      expect(() => compile(dirty, 'WALKING')).toThrow();
      expect(
        weeklyProgramRunningTextFindings(JSON.stringify(dirty), f.strategy),
      ).toEqual([
        {
          field: 'title',
          term: 'corrida',
          excerpt: 'Semana de caminhada e corrida',
        },
        {
          field: 'slots.session_1.recovery',
          term: 'trote',
          excerpt: 'Descanse; um trote leve ajuda na recuperação.',
        },
        {
          field: 'slots.session_1.main.activities[0].instruction',
          term: 'corra',
          excerpt: 'Caminhe e, no fim, corra dois minutos.',
        },
      ]);
    });
    it('finds nothing in a clean program, outside WALKING or in malformed text', () => {
      expect(
        weeklyProgramRunningTextFindings(JSON.stringify(f.program), f.strategy),
      ).toEqual([]);
      const running = weeklyProgramFixture('RUNNING');
      expect(
        weeklyProgramRunningTextFindings(
          JSON.stringify(dirty),
          running.strategy,
        ),
      ).toEqual([]);
      expect(
        weeklyProgramRunningTextFindings(JSON.stringify(dirty), {
          ...f.strategy,
          runningTransitionAuthorized: true,
        }),
      ).toEqual([]);
      for (const raw of ['{', 'null', '[]', '{"slots":7,"title":3}'])
        expect(weeklyProgramRunningTextFindings(raw, f.strategy)).toEqual([]);
    });
  });
});

// Battery 21/10: crossfit named an ENDURANCE "Corrida leve ou caminhada" with
// mode WALK; gym_knee used a SQUAT leg press under KNEE_LOAD. Both are still
// rejected by the validator; the model is only told the rule up front.
describe('weekly model rules in the blueprint', () => {
  const c = (code: 'KNEE_LOAD' | 'OVERHEAD' | 'SPINAL_LOAD' | 'IMPACT') => ({
    code,
    label: code,
    status: 'CONFIRMED' as const,
  });
  it('always states the ENDURANCE name/mode rule', () => {
    expect(workoutWeeklyModelRules([])).toEqual([
      expect.stringContaining('ENDURANCE: o nome deve concordar com mode'),
      expect.stringContaining('Se houver targetSeconds'),
      expect.stringContaining('Nomeie cada exercício'),
      expect.stringContaining('Orçamento de tempo: em cada bloco'),
      expect.stringContaining('Progressão: em state PROGRESS'),
      expect.stringContaining('weeklyRationale até 350 caracteres'),
      expect.stringContaining('Escolha os'),
    ]);
  });
  it('states the validator rule of each active constraint only', () => {
    const rules = workoutWeeklyModelRules([c('KNEE_LOAD'), c('IMPACT')]);
    expect(rules).toHaveLength(9);
    expect(rules.join(' ')).toContain('Esforço com restrição');
    expect(rules[0]).toContain('movementPattern SQUAT');
    expect(rules[0]).toContain('leg press');
    expect(workoutWeeklyModelRules([c('OVERHEAD')])[0]).toContain('VERTICAL');
    expect(workoutWeeklyModelRules([c('SPINAL_LOAD')])[0]).toContain('HINGE');
  });
  it('reaches the model through blueprint.facts without relaxing validation', () => {
    const f = weeklyProgramFixture('HOME');
    expect(f.blueprint.facts.rules).toEqual(
      workoutWeeklyModelRules(f.context.movementConstraints),
    );
  });
  it('compiles a durable blueprint frozen without or with stale facts.rules, never a changed fact', () => {
    const f = weeklyProgramFixture('HOME');
    const { rules: omitted, ...facts } = f.blueprint.facts;
    void omitted;
    const archived = { ...f.blueprint, facts };
    const stale = {
      ...f.blueprint,
      facts: { ...f.blueprint.facts, rules: ['texto de uma versão antiga'] },
    };
    const run = (blueprint: typeof f.blueprint) => () =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(f.program),
        f.context,
        f.strategy,
        blueprint,
      );
    expect(run(archived)).not.toThrow();
    expect(run(stale)).not.toThrow();
    expect(run({ ...f.blueprint, objective: 'ALTERADO' })).toThrow();
  });
});
