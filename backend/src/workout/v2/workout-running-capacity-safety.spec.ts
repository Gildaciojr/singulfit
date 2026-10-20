import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import {
  buildWorkoutWeeklyBlueprint,
  workoutWeeklyProgramSchema,
  type WorkoutWeeklyProgram,
} from './workout-weekly-program.contract';
import {
  classifyWeeklyFailure,
  compileWorkoutWeeklyProgram,
  weeklyProgramRepairAllowed,
} from './workout-weekly-program.compiler';
import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import {
  compileWorkoutDraftV14,
  WorkoutDraftCompilationError,
} from './workout-v14.compiler';
import { v14Fixture } from './workout-v14.fixtures';

function withCapacity(
  context: WorkoutPlanningContext,
  capacity: WorkoutPlanningContext['training']['currentRunningDistanceKm'],
): WorkoutPlanningContext {
  return {
    ...context,
    training: { ...context.training, currentRunningDistanceKm: capacity },
  };
}

function modeEnums(schema: unknown): string[] {
  return [
    ...new Set(
      [
        ...JSON.stringify(schema).matchAll(
          /"mode":\{"type":"string","enum":(\[[^\]]*\])/gu,
        ),
      ].map((match) => match[1]),
    ),
  ];
}

describe('running without capacity stays walking-only (documented, unchanged safety)', () => {
  const fixture = weeklyProgramFixture('RUNNING');

  it.each([
    ['unknown', { status: 'NOT_SET' as const }],
    ['0 km', { status: 'CONFIRMED' as const, value: 0 }],
  ])('V15 schema allows only WALK when capacity is %s', (_label, capacity) => {
    const context = withCapacity(fixture.context, capacity);
    const strategy = new WorkoutPlanningStrategyService().build(context, 15);
    const blueprint = buildWorkoutWeeklyBlueprint(context, strategy);
    expect(
      modeEnums(workoutWeeklyProgramSchema(blueprint, context, strategy)),
    ).toEqual(['["WALK"]']);
  });

  it('keeps a WALK activity named "Trote" UNSAFE and without repair', () => {
    const context = withCapacity(fixture.context, { status: 'NOT_SET' });
    const strategy = new WorkoutPlanningStrategyService().build(context, 15);
    const blueprint = buildWorkoutWeeklyBlueprint(context, strategy);
    const program = JSON.parse(
      JSON.stringify(fixture.program),
    ) as WorkoutWeeklyProgram;
    for (const slot of Object.values(program.slots))
      for (const activity of slot.main.activities)
        if (activity.kind === 'ENDURANCE' && activity.mode === 'RUN')
          Object.assign(activity, { mode: 'WALK', name: 'Trote leve' });
    const candidate = compileWorkoutWeeklyProgram(
      JSON.stringify(program),
      context,
      strategy,
      blueprint,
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
      15,
    );
    const conflicts = result.issues.filter(
      (issue) => issue.code === 'ENDURANCE_MODE_CONFLICT',
    );
    expect(conflicts.length).toBeGreaterThan(0);
    expect(conflicts.every((issue) => issue.severity === 'ERROR')).toBe(true);
    expect(conflicts.map(classifyWeeklyFailure)).toEqual(
      conflicts.map(() => 'UNSAFE'),
    );
    expect(weeklyProgramRepairAllowed(result.issues)).toBe(false);
  });

  it('V14 never admits a running bout with capacity 0', () => {
    const { context, draft } = v14Fixture('RUNNING');
    const strategy = new WorkoutPlanningStrategyService().build(context, 14);
    expect(() =>
      compileWorkoutDraftV14(draft, context, strategy),
    ).not.toThrow();
    const zero = withCapacity(context, { status: 'CONFIRMED', value: 0 });
    try {
      compileWorkoutDraftV14(
        draft,
        zero,
        new WorkoutPlanningStrategyService().build(zero, 14),
      );
      throw new Error('expected rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(WorkoutDraftCompilationError);
      expect(
        (error as WorkoutDraftCompilationError).validation.issues.some(
          (issue) =>
            issue.reason ===
            'CONTINUOUS_RUN_EXCEEDS_CONFIRMED_CAPACITY_OR_UNKNOWN',
        ),
      ).toBe(true);
    }
  });
});
