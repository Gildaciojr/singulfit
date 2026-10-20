import type {
  EnduranceActivity,
  MobilityActivity,
  StrengthActivity,
  WorkoutActivityV2,
  WorkoutBlockV2,
  WorkoutSessionV2,
} from './workout-plan-v2.contract';
import {
  WORKOUT_KCAL_ESTIMATE_VERSION,
  estimateWorkoutSessionKcal,
  workoutActivityMet,
} from './workout-kcal-estimator';

const base = {
  activityKey: 'a1',
  name: 'Atividade',
  source: 'MODEL_GENERATED' as const,
  movementPattern: 'SQUAT' as const,
  equipment: [],
  instruction: 'Execute com controle.',
  alerts: [],
  appliedConstraintCodes: [],
};
const strength = (
  intensity: StrengthActivity['intensity'] = 'MODERATE',
): StrengthActivity => ({
  ...base,
  kind: 'STRENGTH',
  sets: 3,
  repetitions: '10',
  restSeconds: 60,
  intensity,
});
const endurance = (
  mode: EnduranceActivity['mode'],
  durationMinutes: number,
  distanceKm: number | null,
  intensity: EnduranceActivity['intensity'] = 'MODERATE',
): EnduranceActivity => ({
  ...base,
  movementPattern: 'LOCOMOTION',
  kind: 'ENDURANCE',
  mode,
  durationMinutes,
  distanceKm,
  intensity,
});
const mobility: MobilityActivity = {
  ...base,
  movementPattern: 'MOBILITY',
  kind: 'MOBILITY',
  repetitions: null,
  holdSeconds: null,
  durationSeconds: 300,
};
const block = (
  activities: WorkoutActivityV2[],
  work: WorkoutBlockV2['work'] = null,
): WorkoutBlockV2 => ({
  blockKey: 'b1',
  type: 'STRENGTH',
  title: 'Bloco',
  estimatedDurationMinutes: 10,
  activities,
  work,
});
const session = (...blocks: WorkoutBlockV2[]): WorkoutSessionV2 => ({
  sessionKey: 's1',
  sequence: 1,
  label: 'Sessão 1',
  estimatedDurationMinutes: 30,
  blocks,
});

describe('workout kcal estimator', () => {
  it('uses Compendium METs by kind and intensity', () => {
    expect(workoutActivityMet(strength('LIGHT'))).toBe(3);
    expect(workoutActivityMet(strength('MODERATE'))).toBe(3.5);
    expect(workoutActivityMet(strength('HIGH'))).toBe(6);
    expect(workoutActivityMet(mobility)).toBe(2.3);
    expect(
      workoutActivityMet(endurance('WALK', 30, null, 'CONVERSATIONAL')),
    ).toBe(3);
    expect(workoutActivityMet(endurance('CYCLE', 30, null))).toBe(6.8);
  });

  it('uses running speed when distance and duration are explicit', () => {
    expect(workoutActivityMet(endurance('RUN', 30, 5))).toBe(9.8); // 10 km/h
    expect(workoutActivityMet(endurance('RUN', 60, 5))).toBe(6); // 5 km/h
    expect(workoutActivityMet(endurance('RUN', 30, null, 'HIGH'))).toBe(10);
  });

  it('computes net kcal ranges from the duration estimate and body weight', () => {
    // 3x10, 60 s rest: 3 to 5 min; (3.5 - 1) x 70 kg x min / 60.
    expect(
      estimateWorkoutSessionKcal(session(block([strength()])), 70),
    ).toEqual({
      minutesMin: 3,
      minutesMax: 5,
      kcalMin: 10,
      kcalMax: 15,
      bodyWeightKg: 70,
      confidence: 'HIGH',
      version: WORKOUT_KCAL_ESTIMATE_VERSION,
    });
    // 5 km in 30 min: (9.8 - 1) x 70 x 0.5 = 308.
    expect(
      estimateWorkoutSessionKcal(session(block([endurance('RUN', 30, 5)])), 70),
    ).toMatchObject({ kcalMin: 310, kcalMax: 310, minutesMin: 30 });
  });

  it('runs a clocked block at the MET of its hardest movement', () => {
    const amrap = block([strength('HIGH'), mobility], {
      format: 'AMRAP',
      durationSeconds: 600,
      rounds: null,
      intervalSeconds: null,
      movementActivityKeys: ['a1'],
    });
    // (6 - 1) x 70 x 10 / 60 = 58.3.
    expect(estimateWorkoutSessionKcal(session(amrap), 70)).toMatchObject({
      kcalMin: 60,
      kcalMax: 60,
    });
  });

  it('adds blocks and never reports a range that shrinks', () => {
    const estimate = estimateWorkoutSessionKcal(
      session(block([mobility]), block([strength(), strength('HIGH')])),
      80,
    );
    expect(estimate).not.toBeNull();
    expect(estimate!.kcalMax).toBeGreaterThanOrEqual(estimate!.kcalMin);
    expect(estimate!.kcalMin % 5).toBe(0);
  });

  it.each([null, 0, 20, 400, Number.NaN])(
    'returns null without a plausible body weight (%s)',
    (weight) => {
      expect(
        estimateWorkoutSessionKcal(session(block([strength()])), weight),
      ).toBeNull();
    },
  );
});
