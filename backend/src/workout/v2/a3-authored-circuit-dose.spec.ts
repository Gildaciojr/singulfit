import {
  compileWorkoutWeeklyProgram,
  weeklyProgramRepairAllowed,
} from './workout-weekly-program.compiler';
import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import type {
  WorkoutWeeklyProgram,
  WeeklyProgramBlock,
} from './workout-weekly-program.contract';
import { WorkoutDraftCompilationError } from './workout-v14.compiler';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { buildWorkoutWeeklyBlueprint } from './workout-weekly-program.contract';

function rejection(run: () => unknown): WorkoutDraftCompilationError {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof WorkoutDraftCompilationError) return error;
    throw error;
  }
  throw new Error('Expected proposal rejection');
}

function repeatedProgram(clock: WeeklyProgramBlock['clock'], sets: number) {
  const fixture = weeklyProgramFixture('CROSSFIT');
  const program: WorkoutWeeklyProgram = {
    ...fixture.program,
    slots: Object.fromEntries(
      Object.entries(fixture.program.slots).map(([key, slot]) => [
        key,
        {
          ...slot,
          main: {
            ...slot.main,
            clock,
            activities: slot.main.activities.map((activity) =>
              activity.kind === 'RESISTANCE'
                ? { ...activity, sets, restSeconds: 90 }
                : activity,
            ),
          },
        },
      ]),
    ),
  };
  const compile = (preserveAuthored: boolean) =>
    compileWorkoutWeeklyProgram(
      JSON.stringify(program),
      fixture.context,
      fixture.strategy,
      // Dose is under test; a single-set circuit is shorter than the target.
      {
        ...fixture.blueprint,
        slots: fixture.blueprint.slots.map(
          ({ targetSeconds: _, ...slot }) => slot,
        ),
      },
      fixture.blueprint.requestText,
      preserveAuthored ? { circuitDosePolicy: 'PRESERVE_AUTHORED_V1' } : {},
    );
  return { program, compile };
}

describe('A3: new circuit operations preserve the authored dose', () => {
  it('keeps a shorter EMOM when only a time ceiling is known', () => {
    const result = repeatedProgram({ format: 'EMOM', cycles: 4 }, 1).compile(true);
    expect(result.sessions[0].blocks[1].work).toMatchObject({
      format: 'EMOM', rounds: 12, durationSeconds: 720,
    });
  });

  it('requests repair instead of converting an oversized EMOM into AMRAP', () => {
    const draft = repeatedProgram({ format: 'EMOM', cycles: 22 }, 1);
    const { validation } = rejection(() => draft.compile(true));
    expect(validation.issues).toContainEqual(expect.objectContaining({
      reason: 'DOSE_EXCEEDS_AUTHORED_BUDGET',
      details: expect.objectContaining({ repetitions: 22, observed: 3960 }),
    }));
    expect(weeklyProgramRepairAllowed(validation.issues)).toBe(true);
  });

  it.each([
    { format: 'ROUNDS', rounds: 3 },
    { format: 'FOR_TIME', rounds: 3 },
    { format: 'AMRAP' },
    { format: 'EMOM', cycles: 4 },
  ] as const)('rejects ambiguous sets in %j without deleting work', (clock) => {
    const rejected = repeatedProgram(clock, 3);
    const original = JSON.stringify(rejected.program);
    const error = rejection(() => rejected.compile(true));
    expect(
      error.validation.issues.filter((item) => item.path.startsWith('slots.')),
    ).toHaveLength(9);
    expect(error.validation.issues).toContainEqual({
      code: 'INVALID_PARAMETER',
      severity: 'ERROR',
      category: 'STRUCTURAL',
      reason: 'CIRCUIT_DOSE_IS_PER_ROUND',
      path: 'slots.session_1.main.activities[0].sets',
      details: { observed: 3, maximum: 1, unit: 'SETS' },
    });
    expect(weeklyProgramRepairAllowed(error.validation.issues)).toBe(true);
    expect(JSON.stringify(rejected.program)).toBe(original);

    // A newly authored, unambiguous proposal is compiled under the same checks.
    const repaired = repeatedProgram(clock, 1).compile(true);
    expect(repaired.sessions).toHaveLength(3);
    expect(
      repaired.sessions.flatMap((session) =>
        session.blocks.flatMap((block) =>
          block.activities.filter((activity) => activity.kind === 'STRENGTH'),
        ),
      ),
    ).toEqual(expect.arrayContaining([expect.objectContaining({ sets: 1 })]));

    // Only the unmarked historical contract keeps the existing normalization.
    const replay = rejected.compile(false);
    expect(
      replay.sessions
        .flatMap((session) =>
          session.blocks.flatMap((block) =>
            block.activities.flatMap((activity) =>
              activity.kind === 'STRENGTH' ? [activity.sets] : [],
            ),
          ),
        )
        .every((sets) => sets === 1),
    ).toBe(true);
  });

  it('preserves multiple sequential sets without rewriting them', () => {
    const f = weeklyProgramFixture('HOME');
    const output = compileWorkoutWeeklyProgram(
      JSON.stringify(f.program),
      f.context,
      f.strategy,
      f.blueprint,
      f.blueprint.requestText,
      { circuitDosePolicy: 'PRESERVE_AUTHORED_V1' },
    );
    const sets = output.sessions.flatMap((session) =>
      session.blocks.flatMap((block) =>
        block.activities.flatMap((activity) =>
          activity.kind === 'STRENGTH' ? [activity.sets] : [],
        ),
      ),
    );
    expect(sets.length).toBeGreaterThan(0);
    expect(sets.every((count) => count === 2)).toBe(true);
  });

  it('does not hide an unsafe effort behind an ambiguous circuit dose', () => {
    const f = weeklyProgramFixture('CROSSFIT');
    const context = {
      ...f.context,
      training: {
        ...f.context.training,
        experience: {
          status: 'CONFIRMED' as const,
          value: 'BEGINNER' as const,
        },
      },
    };
    const strategy = new WorkoutPlanningStrategyService().build(context, 15);
    const blueprint = buildWorkoutWeeklyBlueprint(context, strategy);
    const program: WorkoutWeeklyProgram = {
      ...f.program,
      slots: Object.fromEntries(
        Object.entries(f.program.slots).map(([key, slot]) => [
          key,
          {
            ...slot,
            main: {
              ...slot.main,
              activities: slot.main.activities.map((activity) =>
                activity.kind === 'RESISTANCE'
                  ? { ...activity, sets: 3, effort: { kind: 'RPE', value: 9 } }
                  : activity,
              ),
            },
          },
        ]),
      ),
    };
    const original = JSON.stringify(program);
    const error = rejection(() =>
      compileWorkoutWeeklyProgram(
        original,
        context,
        strategy,
        blueprint,
        blueprint.requestText,
        { circuitDosePolicy: 'PRESERVE_AUTHORED_V1' },
      ),
    );
    expect(error.validation.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'CIRCUIT_DOSE_IS_PER_ROUND' }),
        expect.objectContaining({
          code: 'INTENSITY_EXCESSIVE',
          category: 'SAFETY',
          reason: 'BEGINNER_EFFORT_EXCEEDS_ENVELOPE',
        }),
      ]),
    );
    expect(weeklyProgramRepairAllowed(error.validation.issues)).toBe(false);
    expect(JSON.stringify(program)).toBe(original);
  });

  it('keeps the volume rejection after an unambiguous replacement proposal', () => {
    const f = weeklyProgramFixture('HOME');
    const program: WorkoutWeeklyProgram = {
      ...f.program,
      slots: Object.fromEntries(
        Object.entries(f.program.slots).map(([key, slot]) => [
          key,
          {
            ...slot,
            main: {
              ...slot.main,
              clock: { format: 'ROUNDS', rounds: 7 },
              activities: slot.main.activities.map((activity) =>
                activity.kind === 'RESISTANCE'
                  ? { ...activity, sets: 1 }
                  : activity,
              ),
            },
          },
        ]),
      ),
    };
    expect(
      rejection(() =>
        compileWorkoutWeeklyProgram(
          JSON.stringify(program),
          f.context,
          f.strategy,
          f.blueprint,
          f.blueprint.requestText,
          { circuitDosePolicy: 'PRESERVE_AUTHORED_V1' },
        ),
      ).validation.issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'VOLUME_EXCESSIVE',
          reason: 'CONTEXTUAL_STRENGTH_VOLUME_EXCESSIVE',
        }),
      ]),
    );
  });
});
