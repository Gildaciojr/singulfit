import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { canonicalizeWorkoutTimedDurations } from './workout-timed-duration.canonicalizer';
import {
  reconcileWorkoutPrescriptions,
  normalizeWorkoutExecutionText,
} from './workout-prescription.policy';
import {
  realReplayCandidateOutput,
  realReplayPrepared,
} from './workout-real-replay-p01.fixtures';
import { controlledWorkoutReplayRepair } from './workout-real-replay-p01-repair.fixtures';

describe('P0.1 real incident replay, anonymized technical context', () => {
  const parser = new WorkoutPlanV2Parser();
  const validator = new WorkoutPlanV2Validator();
  it('recovers four temporal doses and blocks the structural errors plus the newly measurable cooldown contradiction', () => {
    const parsed = parser.parse(realReplayCandidateOutput);
    const normalized = reconcileWorkoutPrescriptions(
      canonicalizeWorkoutTimedDurations(parsed),
    );
    if (!realReplayPrepared.context || !realReplayPrepared.strategy)
      throw new Error('Frozen context missing');
    const result = validator.validate(
      normalized,
      realReplayPrepared.context,
      realReplayPrepared.strategy,
      true,
      true,
      true,
    );
    expect(result.status).toBe('INVALID');
    expect(result.issues.filter((issue) => issue.severity === 'ERROR')).toEqual(
      [
        {
          code: 'WORK_STRUCTURE_INVALID',
          severity: 'ERROR',
          path: 'warmup_home_1',
        },
        {
          code: 'WORK_STRUCTURE_INVALID',
          severity: 'ERROR',
          path: 'main_circuit_1',
        },
        { code: 'DUPLICATE_KEY', severity: 'ERROR', path: 'agachamento_curto' },
        {
          code: 'WORK_STRUCTURE_INVALID',
          severity: 'ERROR',
          category: 'STRUCTURAL',
          reason: 'EXPLICIT_SEQUENTIAL_DOSE_EXCEEDS_CLOCK',
          path: 'cooldown_home_1.work.durationSeconds',
        },
      ],
    );
    const activities = normalized.sessions.flatMap((session) =>
      session.blocks.flatMap((block) => block.activities),
    );
    for (const [key, minimum, maximum, perSide, alternating] of [
      ['prancha_alta', 30, 40, false, false],
      ['montanha_alta', 40, 40, false, true],
      ['respiracao_deitada', 120, 120, false, false],
      ['alongamento_quadril', 60, 60, true, false],
    ] as const)
      expect(
        activities.find((activity) => activity.activityKey === key)
          ?.prescription?.execution,
      ).toEqual({ kind: 'SECONDS', minimum, maximum, perSide, alternating });
    expect(realReplayPrepared.strategy.sessionCount).toBe(1);
    expect(realReplayPrepared.strategy.authorizedEquipment).toEqual([
      'BODYWEIGHT',
    ]);
    expect(reconcileWorkoutPrescriptions(normalized)).toEqual(normalized);
    expect(parser.parse(realReplayCandidateOutput)).toEqual(parsed);
  });
  it('accepts a controlled model repair only after complete revalidation with the same constraints', () => {
    if (!realReplayPrepared.context || !realReplayPrepared.strategy)
      throw new Error('Frozen context missing');
    const repaired = reconcileWorkoutPrescriptions(
      canonicalizeWorkoutTimedDurations(controlledWorkoutReplayRepair()),
    );
    const result = validator.validate(
      repaired,
      realReplayPrepared.context,
      realReplayPrepared.strategy,
      true,
      true,
      true,
    );
    expect(result.issues.filter((issue) => issue.severity === 'ERROR')).toEqual(
      [],
    );
    expect(repaired.sessions).toHaveLength(1);
    expect(repaired.sessions[0].weekday).toBe('MONDAY');
  });
  it('rejects a single-pass clock below the explicit per-side minimum after all other repairs', () => {
    if (!realReplayPrepared.context || !realReplayPrepared.strategy)
      throw new Error('Frozen context missing');
    const repaired = reconcileWorkoutPrescriptions(
      controlledWorkoutReplayRepair(),
    );
    const tooShort = {
      ...repaired,
      sessions: repaired.sessions.map((session) => ({
        ...session,
        blocks: session.blocks.map((block) =>
          block.blockKey === 'cooldown_home_1' && block.work
            ? { ...block, work: { ...block.work, durationSeconds: 239 } }
            : block,
        ),
      })),
    };
    expect(
      validator.validate(
        tooShort,
        realReplayPrepared.context,
        realReplayPrepared.strategy,
        true,
        true,
        true,
      ).issues,
    ).toContainEqual(
      expect.objectContaining({
        code: 'WORK_STRUCTURE_INVALID',
        reason: 'EXPLICIT_SEQUENTIAL_DOSE_EXCEEDS_CLOCK',
      }),
    );
  });
  it.each([
    ['30 a 40s', '30-40 s'],
    ['alternado por 40s', '40 s alternando lados'],
    ['2 min', '120 s'],
    ['1 min por lado', '60 s por lado'],
    ['30–40 segundos por perna', '30-40 s por perna'],
  ])('normalizes only explicit duration semantics: %s', (source, expected) => {
    expect(
      normalizeWorkoutExecutionText(source, {
        movementPattern: 'CORE',
        prescription: {
          execution: {
            kind: 'SECONDS',
            minimum: null,
            maximum: null,
            perSide: false,
            alternating: false,
          },
          load: null,
          effort: null,
          enduranceMetrics: [],
        },
      }),
    ).toBe(expected);
    expect(normalizeWorkoutExecutionText(expected)).toBe(expected);
  });
  it.each([
    '2 m',
    'talvez 30s',
    '30s ou 12 repetições',
    '30s com 20kg',
    '40 a 30s',
    '0 min',
    'alternado por tempo confortável',
  ])('does not invent a dose or reinterpret a distance: %s', (source) => {
    expect(normalizeWorkoutExecutionText(source)).toBeNull();
  });
});
