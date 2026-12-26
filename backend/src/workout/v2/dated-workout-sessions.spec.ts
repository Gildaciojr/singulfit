import { datedWorkoutSessions } from './dated-workout-sessions';
import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import {
  buildWorkoutWeeklyBlueprint,
  workoutWeeklyProgramSchema,
  resolveWeeklyProgramSchema,
} from './workout-weekly-program.contract';
import { draftSchemaIssue } from './workout-v14.schema';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';

describe('dated gym and running sessions', () => {
  const text = 'academia hoje e corrida no sábado';
  const at = new Date('2026-12-24T01:00:00Z');
  const dated = datedWorkoutSessions(text, at, 'America/Sao_Paulo')!;
  it('uses the local request date and preserves both bindings in either order', () => {
    expect(dated).toEqual([
      { modality: 'GYM_STRENGTH', date: '2026-12-23', weekday: 'WEDNESDAY' },
      { modality: 'RUNNING', date: '2026-12-26', weekday: 'SATURDAY' },
    ]);
    expect(
      datedWorkoutSessions(
        'corrida no sábado e academia hoje',
        at,
        'America/Sao_Paulo',
      ),
    ).toEqual(dated);
    expect(
      datedWorkoutSessions(
        'academia hoje ou corrida no sábado',
        at,
        'America/Sao_Paulo',
      ),
    ).toBeUndefined();
  });
  it('keeps each declared inventory with its own session, including a home equipment list', () => {
    const sessions = datedWorkoutSessions(
      'crossfit hoje com barra e amanh\u00e3 em casa com halteres e el\u00e1sticos',
      at,
      'America/Sao_Paulo',
    );
    expect(sessions?.map((s) => s.equipment)).toEqual([
      ['BODYWEIGHT', 'BARBELL'],
      ['BODYWEIGHT', 'DUMBBELL', 'RESISTANCE_BAND'],
    ]);
  });
  it.each([
    ['2026-12-24T01:00:00Z', 'WEDNESDAY', false, undefined],
    ['2026-12-27T01:00:00Z', 'SATURDAY', false, undefined],
    ['2027-01-01T01:00:00Z', 'THURSDAY', true, undefined],
    [
      '2027-01-01T01:00:00Z',
      'THURSDAY',
      true,
      'crossfit hoje e amanhã em casa sem equipamento',
    ],
    [
      '2027-01-01T01:00:00Z',
      'THURSDAY',
      true,
      'crossfit hoje com barra e amanhã em casa sem equipamento',
    ],
  ] as const)(
    'compiles both sessions for local request %s and rejects swapped main blocks',
    (instant, firstDay, crossHome, request?: string) => {
      const text =
        request ??
        (crossHome
          ? 'crossfit hoje e amanh\u00e3 em casa com halteres'
          : 'academia hoje e corrida no s\u00e1bado');
      const dated = datedWorkoutSessions(
        text,
        new Date(instant),
        'America/Sao_Paulo',
      )!;
      expect(dated.map((s) => s.weekday)).toEqual([
        firstDay,
        crossHome ? 'FRIDAY' : 'SATURDAY',
      ]);
      const gym = weeklyProgramFixture(crossHome ? 'HOME' : 'GYM_BEGINNER');
      const run = weeklyProgramFixture(crossHome ? 'CROSSFIT' : 'RUNNING');
      const days = dated.map((s) => s.weekday);
      const context = {
        ...gym.context,
        modality: {
          status: 'CONFIRMED' as const,
          value: 'GENERAL_FITNESS' as const,
        },
        datedSessions: dated,
        training: {
          ...gym.context.training,
          currentRunningDistanceKm:
            run.context.training.currentRunningDistanceKm,
          scheduledTrainingDays: { status: 'CONFIRMED' as const, value: days },
          availableTrainingDays: { status: 'CONFIRMED' as const, value: days },
        },
      };
      const strategy = {
        ...gym.strategy,
        ...(crossHome && {
          authorizedEquipment: [
            ...new Set(dated.flatMap((slot) => slot.equipment ?? [])),
          ],
        }),
        modality: 'GENERAL_FITNESS' as const,
        sessionCount: 2,
      };
      // Dates and modalities are under test here, not the requested duration:
      // the borrowed fixtures are shorter than this schedule's target.
      const built = buildWorkoutWeeklyBlueprint(context, strategy, text);
      const bp = {
        ...built,
        slots: built.slots.map(({ targetSeconds: _, ...slot }) => slot),
      };
      const schema = resolveWeeklyProgramSchema(
        workoutWeeklyProgramSchema(bp, context, strategy),
      );
      const slots = {
        session_1: (crossHome ? run : gym).program.slots.session_1,
        session_2: (crossHome ? gym : run).program.slots.session_1,
      };
      if (crossHome) {
        expect(dated.map((s) => s.equipment)).toEqual([
          text.includes('com barra')
            ? ['BODYWEIGHT', 'BARBELL']
            : expect.arrayContaining(['BARBELL', 'BODYWEIGHT']),
          request ? ['BODYWEIGHT'] : ['BODYWEIGHT', 'DUMBBELL'],
        ]);
      }
      if (crossHome && !request) {
        const home = slots.session_2;
        slots.session_2 = {
          ...home,
          main: {
            ...home.main,
            activities: home.main.activities.map((a, i) =>
              i === 0
                ? {
                    ...a,
                    name: 'Agachamento com halteres',
                    equipment: ['DUMBBELL'],
                  }
                : a,
            ),
          },
        };
      }
      const program = { ...gym.program, slots, weeklyDesign: 'VARIED' };
      expect(draftSchemaIssue(program, schema)).toBeNull();
      if (crossHome) {
        // Equipment the first session was not given; a box baseline has dumbbells.
        const foreign = dated[0].equipment?.includes('DUMBBELL')
          ? 'MACHINE'
          : 'DUMBBELL';
        for (const [slotKey, equipment] of [
          ['session_1', foreign],
          ['session_2', 'BARBELL'],
        ] as const) {
          const invalid = structuredClone(program);
          Object.assign(invalid.slots[slotKey].main.activities[0], {
            equipment: [equipment],
          });
          expect(draftSchemaIssue(invalid, schema)).not.toBeNull();
        }
      }
      expect(
        draftSchemaIssue(
          {
            ...program,
            slots: { session_1: slots.session_2, session_2: slots.session_1 },
          },
          schema,
        ),
      ).not.toBeNull();
      const candidate = compileWorkoutWeeklyProgram(
        JSON.stringify(program),
        context,
        strategy,
        bp,
      );
      expect(candidate.sessions.map((s) => s.weekday)).toEqual(days);
      if (request) {
        for (const [index, session] of candidate.sessions.entries()) {
          for (const activity of session.blocks.flatMap(
            (block) => block.activities,
          )) {
            for (const item of activity.equipment)
              expect(dated[index].equipment).toContain(item);
          }
        }
      }
      if (crossHome) {
        expect(candidate.sessions[0].label).toContain('CrossFit');
        expect(candidate.sessions[1].label).toContain('Treino em casa');
        expect(candidate.sessions.map((s) => s.label)).toEqual([
          expect.stringContaining('31/12/2026'),
          expect.stringContaining('01/01/2027'),
        ]);
        expect(dated.map((s) => s.modality)).toEqual([
          'CROSSFIT',
          'HOME_WORKOUT',
        ]);
      }
      const issues = new WorkoutPlanV2Validator().validate(
        candidate,
        context,
        strategy,
        true,
        true,
        true,
        true,
        true,
        15,
      ).issues;
      expect(issues.filter((i) => i.severity === 'ERROR')).toEqual([]);
    },
  );
});
