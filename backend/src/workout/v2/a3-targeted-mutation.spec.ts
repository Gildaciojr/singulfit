import { applyWorkoutTargetedMutation } from './workout-targeted-mutation.policy';
import {
  qualityCandidate,
  qualityPlan,
  qualitySession,
  strength,
} from './workout-quality.fixtures';
import type {
  WorkoutActivityV2,
  WorkoutPlanV2,
} from './workout-plan-v2.contract';

function fixture(original: WorkoutActivityV2, replacement: WorkoutActivityV2) {
  const source: WorkoutPlanV2 = {
    ...qualityPlan(),
    sessions: [qualitySession('session', [original, strength('untouched')])],
  };
  const candidate = {
    ...qualityCandidate([qualitySession('proposal-session', [replacement])]),
    substitutions: [
      {
        substitutionKey: 'replacement',
        sourceActivityKey: original.activityKey,
        alternativeActivityKey: replacement.activityKey,
        reason: 'PREFERENCE' as const,
        functionPreserved: true,
        confirmationRequired: false,
      },
    ],
  };
  return { source, candidate };
}

describe('A3 targeted substitutions preserve the existing program', () => {
  it('preserves the complete known typed dose and effort, calendar and unrelated exercises', () => {
    const original = {
      ...strength('target'),
      prescription: {
        execution: {
          kind: 'COUNT' as const,
          minimum: 8,
          maximum: 12,
          perSide: false,
          alternating: false,
        },
        effort: { kind: 'RIR' as const, value: 3 },
        load: null,
        enduranceMetrics: [],
      },
    };
    const replacement = {
      ...original,
      activityKey: 'alternative',
      name: 'Agachamento na caixa',
      sets: 8,
      repetitions: '20',
      restSeconds: 10,
      prescription: {
        ...original.prescription,
        execution: {
          ...original.prescription.execution,
          minimum: 20,
          maximum: 20,
        },
        effort: { kind: 'RPE' as const, value: 9 },
      },
    };
    const { source, candidate } = fixture(original, replacement);
    const before = JSON.stringify({ source, candidate });
    const result = applyWorkoutTargetedMutation(candidate, source, 'target');
    const changed = result.sessions[0].blocks[0].activities[0];
    expect(changed).toMatchObject({
      activityKey: 'target',
      name: replacement.name,
      sets: 4,
      repetitions: '8–12',
      restSeconds: 90,
      prescription: original.prescription,
    });
    expect(result.sessions[0].blocks[0].activities[1]).toBe(
      source.sessions[0].blocks[0].activities[1],
    );
    expect(result.sessions[0].sessionKey).toBe('session');
    expect(result.progression).toBe(source.progression);
    expect(JSON.stringify({ source, candidate })).toBe(before);
  });

  it('B5/H5: never transfers the original exercise load to the replacement', () => {
    const original = {
      ...strength('target'),
      prescription: {
        execution: {
          kind: 'COUNT' as const,
          minimum: 8,
          maximum: 12,
          perSide: false,
          alternating: false,
        },
        effort: { kind: 'RIR' as const, value: 2 },
        load: {
          kind: 'LOAD_KG' as const,
          value: 120,
          basis: 'USER_REPORTED' as const,
          referenceId: 'leg-press',
        },
        enduranceMetrics: [],
      },
    };
    const { source, candidate } = fixture(original, {
      ...original,
      activityKey: 'alternative',
      name: 'Agachamento livre',
    });
    const changed = applyWorkoutTargetedMutation(candidate, source, 'target')
      .sessions[0].blocks[0].activities[0];
    expect(changed.prescription).toMatchObject({
      execution: original.prescription.execution,
      effort: original.prescription.effort,
      load: null,
    });
  });

  it('rejects an ambiguous mapping instead of silently choosing an alternative', () => {
    const original = strength('target');
    const replacement = { ...original, name: 'Agachamento na caixa' };
    const { source, candidate } = fixture(original, replacement);
    candidate.substitutions.push({
      ...candidate.substitutions[0],
      substitutionKey: 'another',
      alternativeActivityKey: 'other',
    });
    expect(() =>
      applyWorkoutTargetedMutation(candidate, source, 'target'),
    ).toThrow();
  });

  it('does not treat a case-only rename as an exercise substitution', () => {
    const original = strength('target');
    const { source, candidate } = fixture(original, {
      ...original,
      activityKey: 'alternative',
      name: ` ${original.name.toUpperCase()} `,
    });
    expect(() =>
      applyWorkoutTargetedMutation(candidate, source, 'target'),
    ).toThrow();
  });

  it('does not replace a run with a walk while silently retaining its distance and intensity', () => {
    const original: WorkoutActivityV2 = {
      ...strength('target'),
      kind: 'ENDURANCE',
      mode: 'RUN',
      name: 'Corrida',
      durationMinutes: 20,
      distanceKm: 3,
      intensity: 'LIGHT',
    };
    const { source, candidate } = fixture(original, {
      ...original,
      activityKey: 'alternative',
      name: 'Caminhada',
      mode: 'WALK',
    });
    expect(() =>
      applyWorkoutTargetedMutation(candidate, source, 'target'),
    ).toThrow();
  });
});
