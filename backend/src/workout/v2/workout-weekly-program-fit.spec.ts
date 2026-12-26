import { weeklyProgramRepairAllowed } from './workout-weekly-program.compiler';
import type {
  WorkoutActivityV2,
  WorkoutBlockV2,
  WorkoutPlanValidationIssue,
} from './workout-plan-v2.contract';
import { mandatoryWorkoutBlockMinutes } from './workout-duration-estimator';
import { workoutStructuralActivityIssue } from './workout-plan-v2-quality.policy';

const conflict = {
  code: 'ENDURANCE_MODE_CONFLICT',
  severity: 'ERROR',
  path: 's_1_b_2_a_1',
} as WorkoutPlanValidationIssue;

describe('walk/run naming repair', () => {
  it('asks for one new proposal only when running capacity is confirmed', () => {
    expect(weeklyProgramRepairAllowed([conflict], true)).toBe(true);
    expect(weeklyProgramRepairAllowed([conflict])).toBe(false);
  });
});

describe('block duration', () => {
  it('keeps 90 s + 3 x 70 s within five minutes', () => {
    const block = {
      activities: [90, 70, 70, 70].map((durationSeconds) => ({
        kind: 'TIMED',
        durationSeconds,
      })),
    } as unknown as WorkoutBlockV2;
    expect(mandatoryWorkoutBlockMinutes(block)).toBe(5);
  });
});

describe('walk that orders a run', () => {
  const walk = (instruction: string) =>
    workoutStructuralActivityIssue({
      kind: 'ENDURANCE',
      mode: 'WALK',
      name: 'Caminhada leve',
      instruction,
      equipment: ['BODYWEIGHT'],
      activityKey: 'a',
    } as unknown as WorkoutActivityV2);

  it('is a conflict only when the instruction orders running', () => {
    expect(walk('Corra leve em trechos curtos.')?.code).toBe(
      'ENDURANCE_MODE_CONFLICT',
    );
    expect(walk('Caminhe entre os trechos de corrida. Não corra.')).toBeNull();
  });
});
