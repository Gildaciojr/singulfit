import {
  estimateWorkoutActivity,
  mandatoryWorkoutMinutes,
} from './workout-duration-estimator';
import { strength } from './workout-quality.fixtures';

describe('A3 duration keeps explicit dose semantics', () => {
  it('counts both sides from the typed prescription without relying on exercise words', () => {
    const base = {
      ...strength(),
      sets: 1,
      repetitions: '10',
      name: 'Movimento controlado',
      instruction: 'Controle a execução.',
      prescription: {
        execution: {
          kind: 'COUNT' as const,
          minimum: 10,
          maximum: 10,
          perSide: true,
          alternating: false,
        },
        effort: null,
        load: null,
        enduranceMetrics: [],
      },
    };
    const bilateral = estimateWorkoutActivity({
      ...base,
      prescription: {
        ...base.prescription,
        execution: { ...base.prescription.execution, perSide: false },
      },
    });
    const unilateral = estimateWorkoutActivity(base);
    expect(unilateral.minimumMinutes).toBe(bilateral.minimumMinutes * 2);
    expect(unilateral.maximumMinutes).toBe(bilateral.maximumMinutes * 2);
    expect(unilateral.confidence).toBe('LOW');
  });

  it('retains the provable lower bound of repeated mobility holds without a total clock', () => {
    expect(
      mandatoryWorkoutMinutes({
        ...strength(),
        kind: 'MOBILITY',
        repetitions: '8–10',
        holdSeconds: 30,
        durationSeconds: null,
      }),
    ).toBe(4);
    expect(
      mandatoryWorkoutMinutes({
        ...strength(),
        kind: 'MOBILITY',
        repetitions: null,
        holdSeconds: 30,
        durationSeconds: null,
      }),
    ).toBe(0);
  });

  it('does not add repeated mobility holds to an already authored total clock', () => {
    expect(
      mandatoryWorkoutMinutes({
        ...strength(),
        kind: 'MOBILITY',
        repetitions: '8',
        holdSeconds: 30,
        durationSeconds: 300,
      }),
    ).toBe(5);
  });
});
