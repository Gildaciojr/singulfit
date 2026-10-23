import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { qualitySession, strength } from './workout-quality.fixtures';
import type {
  WorkoutActivityV2,
  WorkoutBlockV2,
  WorkoutPrescription,
} from './workout-plan-v2.contract';

const prescription: WorkoutPrescription = {
  execution: {
    kind: 'COUNT',
    minimum: 8,
    maximum: 8,
    perSide: false,
    alternating: false,
  },
  load: null,
  effort: { kind: 'RPE', value: 3 },
  enduranceMetrics: [],
};
const activity = (): WorkoutActivityV2 => ({
  ...strength(),
  sets: 2,
  repetitions: '8',
  restSeconds: 60,
  intensity: 'LIGHT',
  prescription,
});
function present(
  value: WorkoutActivityV2,
  type: WorkoutBlockV2['type'] = 'WARM_UP',
  work?: WorkoutBlockV2['work'],
) {
  const base = qualitySession('synthetic-session', [value]);
  return new WorkoutPlanV2Formatter().formatSession({
    ...base,
    blocks: base.blocks.map((block) => ({
      ...block,
      type,
      title: 'Preparação',
      work,
    })),
  });
}

describe('A3: compact blocks preserve the actual prescription', () => {
  it.each(['WARM_UP', 'COOLDOWN', 'RECOVERY'] as const)(
    'keeps sets, rest and perceived effort in %s',
    (type) => {
      const before = activity();
      const snapshot = JSON.stringify(before);
      const output = present(before, type);
      expect(output).toContain('2 × 8 repetições');
      expect(output).toContain('descanso 1 min');
      expect(output).toContain('esforço 3/10');
      expect(JSON.stringify(before)).toBe(snapshot);
    },
  );

  it.each([
    [{ kind: 'RIR', value: 2 }, 'pare com ~2 de sobra'],
    [
      { kind: 'TECHNICAL_FAILURE', value: null },
      'até a falha técnica, sem perder a postura',
    ],
    [
      { kind: 'MAXIMUM_TECHNICAL_REPS', value: null },
      'máximo de repetições mantendo a técnica',
    ],
  ] as const)('keeps typed effort %j', (effort, text) => {
    expect(
      present({ ...activity(), prescription: { ...prescription, effort } }),
    ).toContain(text);
  });

  it('keeps the prescribed load and its actual provenance', () => {
    const output = present({
      ...activity(),
      prescription: {
        ...prescription,
        load: {
          kind: 'LOAD_KG',
          value: 10,
          basis: 'USER_REPORTED',
          referenceId: 'synthetic-reference',
        },
      },
    });
    expect(output).toContain('Referência informada por você: 10 kg');
    expect(output).not.toContain('Carga sugerida');
  });

  it('keeps endurance distance, pace and heart rate without adding another execution clock', () => {
    const base = strength();
    const value: WorkoutActivityV2 = {
      ...base,
      kind: 'ENDURANCE',
      mode: 'RUN',
      movementPattern: 'LOCOMOTION',
      name: 'Corrida leve',
      durationMinutes: 2,
      distanceKm: 0.3,
      intensity: 'LIGHT',
      prescription: {
        execution: null,
        load: null,
        effort: { kind: 'RPE', value: 3 },
        enduranceMetrics: [
          {
            kind: 'PACE_SECONDS_PER_KM',
            value: 400,
            basis: 'OBSERVED',
            referenceId: 'synthetic-pace',
          },
          {
            kind: 'HEART_RATE_BPM',
            value: 100,
            basis: 'USER_REPORTED',
            referenceId: 'synthetic-heart-rate',
          },
        ],
      },
    };
    const output = present(value);
    expect(output).toContain('Corrida leve — 2 min · 0.3 km');
    expect(output).toContain('Referência registrada: 6:40/km');
    expect(output).toContain('Referência informada por você: 100 bpm');
    expect(output).toContain('esforço 3/10');
    expect(output).not.toContain('repetições');
  });

  it('keeps native interval work and recovery as one prescription', () => {
    const base = strength();
    const value: WorkoutActivityV2 = {
      ...base,
      kind: 'TIMED',
      movementPattern: 'LOCOMOTION',
      name: 'Marcha no lugar',
      durationSeconds: 150,
      workSeconds: 30,
      recoverySeconds: 30,
      rounds: 3,
      intensity: 'LIGHT',
      prescription: { ...prescription, execution: null },
    };
    const output = present(value);
    expect(output).toContain('3 × 30s (pausa 30s)');
    expect(output.match(/3 × 30s/gu)).toHaveLength(1);
    expect(output).not.toContain('descanso 1 min');
  });

  it('keeps the hold instruction and repetitions for mobility', () => {
    const base = strength();
    const value: WorkoutActivityV2 = {
      ...base,
      kind: 'MOBILITY',
      movementPattern: 'MOBILITY',
      name: 'Mobilidade dinâmica',
      durationSeconds: null,
      holdSeconds: 20,
      repetitions: '3',
      prescription: {
        ...prescription,
        execution: { ...prescription.execution!, minimum: 3, maximum: 3 },
      },
    };
    expect(present(value)).toContain('segure 20s por posição · 3 repetições');
  });

  it('keeps an authored shared continuous clock even with strength activities', () => {
    const output = present(activity(), 'WARM_UP', {
      format: 'CONTINUOUS',
      durationSeconds: 300,
      rounds: 1,
      intervalSeconds: null,
      movementActivityKeys: ['strength'],
    });
    expect(output).toContain('Aquecimento* · 5 min');
    expect(output).toContain('descanso 1 min');
  });

  it('does not invent effort, load or recovery when no prescription supplied them', () => {
    const output = present({
      ...strength(),
      sets: 1,
      restSeconds: 0,
      prescription: null,
    });
    expect(output).not.toMatch(/esforço|de sobra|kg|descanso|pausa/u);
  });
});
