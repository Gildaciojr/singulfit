import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import { V14_SCENARIOS } from './workout-v14.fixtures';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { qualityPlan } from './workout-quality.fixtures';

describe('A3 modality acceptance with independently authored programs, no provider', () => {
  it.each(V14_SCENARIOS)(
    '%s preserves calendar, equipment, executable clocks and public instructions',
    (scenario) => {
      const f = weeklyProgramFixture(scenario);
      const candidate = compileWorkoutWeeklyProgram(
        JSON.stringify(f.program),
        f.context,
        f.strategy,
        f.blueprint,
        f.blueprint.requestText,
        { circuitDosePolicy: 'PRESERVE_AUTHORED_V1' },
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
      expect(
        validation.issues.filter((issue) => issue.severity === 'ERROR'),
      ).toEqual([]);
      expect(candidate.sessions.map((session) => session.weekday)).toEqual(
        f.blueprint.slots.map((slot) => slot.weekday),
      );
      for (const session of candidate.sessions) {
        expect(session.blocks.length).toBeGreaterThan(0);
        const activities = session.blocks.flatMap((block) => block.activities);
        for (const activity of activities) {
          expect(activity.instruction.trim().length).toBeGreaterThan(0);
          expect(
            activity.equipment.every((equipment) =>
              f.strategy.authorizedEquipment.includes(equipment),
            ),
          ).toBe(true);
          if (scenario === 'HOME')
            expect(activity.equipment).toEqual(['BODYWEIGHT']);
          if (scenario === 'WALKING' && activity.kind === 'ENDURANCE')
            expect(activity.mode).toBe('WALK');
          if (scenario === 'RUNNING' && activity.kind === 'ENDURANCE') {
            expect(['RUN', 'WALK']).toContain(activity.mode);
            expect(activity.distanceKm).toBeNull(); // Timed intervals do not invent distances.
          }
        }
        if (scenario === 'CROSSFIT')
          expect(
            session.blocks.some((block) => block.work?.format === 'AMRAP'),
          ).toBe(true);
      }
      const text = new WorkoutPlanV2Formatter()
        .format({
          ...qualityPlan(),
          ...candidate,
          strategy: f.strategy,
          validation,
        })
        .join('\n');
      expect(text).toContain('Sessão 1');
      expect(text).not.toMatch(
        /activityKey|schemaVersion|CONTEXTUAL_|INVALID_PARAMETER/u,
      );
    },
  );

  it('does not accept a home program that adds gym equipment despite valid clocks', () => {
    const f = weeklyProgramFixture('HOME');
    const slot = f.program.slots.session_1;
    const unauthorized = {
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: slot.main.activities.map((activity, index) =>
              index === 0 ? { ...activity, equipment: ['BARBELL'] } : activity,
            ),
          },
        },
      },
    };
    const before = JSON.stringify(unauthorized);
    expect(() =>
      compileWorkoutWeeklyProgram(
        before,
        f.context,
        f.strategy,
        f.blueprint,
        f.blueprint.requestText,
        { circuitDosePolicy: 'PRESERVE_AUTHORED_V1' },
      ),
    ).toThrow();
    expect(JSON.stringify(unauthorized)).toBe(before);
  });
});
