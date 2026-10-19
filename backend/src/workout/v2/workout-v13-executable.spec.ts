import { createHash } from 'node:crypto';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { canonicalizeWorkoutTimedDurations } from './workout-timed-duration.canonicalizer';
import { reconcileWorkoutPrescriptions } from './workout-prescription.policy';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { workoutExecutableProgrammingIssues } from './workout-executable-programming.policy';
import { homeCanaryTechnicalCandidate } from './workout-home-canary-technical.fixtures';
import {
  qualityContext,
  qualityCandidate,
  qualitySession,
  strength,
} from './workout-quality.fixtures';
import {
  WORKOUT_PLANNING_V2_PROMPT_V9,
  WORKOUT_PLANNING_V2_PROMPT_V10,
  WORKOUT_PLANNING_V2_PROMPT_V11,
  WORKOUT_PLANNING_V2_PROMPT_V12,
  WORKOUT_PLANNING_V2_PROMPT_V13,
  workoutSchemaForAuthorizedEquipment,
} from './workout-planning-v2.prompt.definition';
import type {
  GeneratedWorkoutPlanV2Candidate,
  StrengthActivity,
} from './workout-plan-v2.contract';
import type {
  WorkoutPlanningContext,
  WorkoutExperienceLevel,
} from './workout-planning-context.contract';

const contextFor = (
  experience: WorkoutExperienceLevel = 'BEGINNER',
): WorkoutPlanningContext => {
  const base = qualityContext(['MONDAY', 'WEDNESDAY', 'FRIDAY']);
  return {
    ...base,
    modality: { status: 'CONFIRMED', value: 'HOME_WORKOUT' },
    training: {
      ...base.training,
      experience: { status: 'CONFIRMED', value: experience },
      environment: { status: 'CONFIRMED', value: 'HOME' },
      sessionDurationMinutes: { status: 'CONFIRMED', value: 35 },
    },
  };
};
const raw = () =>
  new WorkoutPlanV2Parser().parse(JSON.stringify(homeCanaryTechnicalCandidate));
const canonical = () =>
  reconcileWorkoutPrescriptions(canonicalizeWorkoutTimedDurations(raw()));
const strategy = new WorkoutPlanningStrategyService();
const validator = new WorkoutPlanV2Validator();
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

describe('V13 executable programming, real canary technical regression (no provider)', () => {
  it('reproduces exactly the original 17 errors and six warnings without hiding unsafe doses', () => {
    const before = JSON.stringify(raw());
    const c = contextFor();
    const result = validator.validate(
      canonical(),
      c,
      strategy.build(c),
      true,
      true,
      true,
      true,
    );
    expect(result.issues.filter((i) => i.severity === 'ERROR')).toHaveLength(
      17,
    );
    expect(result.issues.filter((i) => i.severity === 'WARNING')).toHaveLength(
      6,
    );
    expect(
      result.issues.filter((i) => i.code === 'INTENSITY_EXCESSIVE'),
    ).toHaveLength(8);
    expect(
      result.issues.filter((i) => i.reason === 'REDUNDANT_DOSE_CONFLICT'),
    ).toHaveLength(6);
    expect(JSON.stringify(raw())).toBe(before);
    expect(
      canonical()
        .sessions.flatMap((s) => s.blocks.flatMap((b) => b.activities))
        .filter((a) => 'intensity' in a && a.intensity === 'HIGH'),
    ).toHaveLength(8);
  });
  it('also detects unconfirmed home infrastructure and contradictory progression in the real candidate', () => {
    const c = contextFor();
    const issues = workoutExecutableProgrammingIssues(
      canonical(),
      c,
      strategy.build(c, 13),
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'UNCONFIRMED_HOME_SUPPORT',
          severity: 'ERROR',
        }),
        expect.objectContaining({
          reason: 'EXPLICIT_SET_INCREMENT_EXCEEDS_DECLARED_PERCENT',
          severity: 'ERROR',
        }),
        expect.objectContaining({
          reason: 'SEQUENTIAL_DOSE_EXCEEDS_SHARED_CLOCK',
          severity: 'ERROR',
        }),
      ]),
    );
    expect(
      validator.validate(
        canonical(),
        c,
        strategy.build(c, 13),
        true,
        true,
        true,
        true,
        true,
      ).status,
    ).toBe('INVALID');
  });
  it('keeps V9-V12 immutable while publishing an independently named V13 definition', () => {
    expect(WORKOUT_PLANNING_V2_PROMPT_V13.name).toBe('workout_planning_v2_v13');
    expect(WORKOUT_PLANNING_V2_PROMPT_V13.instructions).toContain(
      '5 minutos = 300 segundos',
    );
    const historical = [
      WORKOUT_PLANNING_V2_PROMPT_V9,
      WORKOUT_PLANNING_V2_PROMPT_V10,
      WORKOUT_PLANNING_V2_PROMPT_V11,
      WORKOUT_PLANNING_V2_PROMPT_V12,
    ];
    const hashes = historical.map(digest);
    expect(hashes).toEqual([
      '502333d34b5a7c1d25433b17cda9d5515d220bcb29d9df0aeffdaa659a2324c5',
      '05c0110b76e17196e95e1354b7d8e21e321f811301d6fe9712e913a49dad8833',
      '89db5052e084a36e0b31a0db984b23265ce93df9c631f8b3841df1dc898e8509',
      'a04bb984dc91da7ed931f6dca84a2b1257b73a3fead2ed31dd3255ba8b20beea',
    ]);
    workoutSchemaForAuthorizedEquipment(
      ['BODYWEIGHT'],
      WORKOUT_PLANNING_V2_PROMPT_V13,
      strategy.build(contextFor(), 13),
    );
    expect(historical.map(digest)).toEqual(hashes);
    expect(WORKOUT_PLANNING_V2_PROMPT_V12.version).toBe(12);
    expect(WORKOUT_PLANNING_V2_PROMPT_V12.schema.name).toBe(
      'workout_plan_v2_v12',
    );
  });
  it.each(['BEGINNER', 'INTERMEDIATE', 'ADVANCED'] as const)(
    'restricts only the appropriate intensity schema for %s',
    (experience) => {
      const c = contextFor(experience);
      const schema = workoutSchemaForAuthorizedEquipment(
        ['BODYWEIGHT'],
        WORKOUT_PLANNING_V2_PROMPT_V13,
        strategy.build(c, 13),
      );
      const enums: unknown[][] = [];
      const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
          value.forEach(visit);
          return;
        }
        const record = value as Record<string, unknown>;
        if (
          record.intensity &&
          typeof record.intensity === 'object' &&
          'enum' in record.intensity &&
          Array.isArray(record.intensity.enum)
        )
          enums.push(record.intensity.enum);
        Object.values(record).forEach(visit);
      };
      visit(schema.schema);
      expect(enums.length).toBeGreaterThan(0);
      expect(enums.some((e) => e.includes('HIGH'))).toBe(
        experience !== 'BEGINNER',
      );
      expect(JSON.stringify(schema)).toContain('exclusiveMinimum');
    },
  );
  it('does not rewrite the V12 compatibility strategy and caps new progression under limitations', () => {
    const c = contextFor();
    expect(
      strategy.build(c).progressionPolicy.maximumWeeklyIncreasePercent,
    ).toBe(100);
    expect(
      strategy.build(c, 13).progressionPolicy.maximumWeeklyIncreasePercent,
    ).toBe(10);
    const limited = {
      ...c,
      movementConstraints: [
        {
          code: 'IMPACT' as const,
          label: 'Sem impacto',
          status: 'CONFIRMED' as const,
        },
      ],
    };
    const s = strategy.build(limited, 13);
    expect(s.progressionPolicy.maximumWeeklyIncreasePercent).toBe(0);
    expect(s.intensityPolicy.qualitativeLevel).toBe('LIGHT');
  });
  it.each(['cadeira', 'caixa', 'mesa', 'degrau', 'parede', 'apoio elevado'])(
    'rejects an undeclared dependency on %s without inventing equipment',
    (support) => {
      const c = contextFor();
      const candidate = qualityCandidate([
        qualitySession('one', [
          { ...strength(), instruction: `Use ${support} para executar.` },
        ]),
      ]);
      expect(
        workoutExecutableProgrammingIssues(candidate, c, strategy.build(c, 13)),
      ).toContainEqual(
        expect.objectContaining({ reason: 'UNCONFIRMED_HOME_SUPPORT' }),
      );
    },
  );
  it.each(['Sem cadeira', 'Não use cadeira', 'Não utilize uma cadeira'])(
    'allows a negative safety warning: %s',
    (instruction) => {
      const c = contextFor();
      const candidate = qualityCandidate([
        qualitySession('one', [{ ...strength(), instruction }]),
      ]);
      expect(
        workoutExecutableProgrammingIssues(candidate, c, strategy.build(c, 13)),
      ).toEqual([]);
    },
  );
  function timedHold(seconds: number, perSide: boolean): StrengthActivity {
    return {
      ...strength('hold'),
      sets: 2,
      restSeconds: 10,
      repetitions: `${seconds} s${perSide ? ' por lado' : ''}`,
      prescription: {
        execution: {
          kind: 'SECONDS',
          minimum: seconds,
          maximum: seconds,
          perSide,
          alternating: false,
        },
        load: null,
        effort: { kind: 'RPE', value: 5 },
        enduranceMetrics: [],
      },
    };
  }
  it.each([
    [false, 50],
    [true, 90],
  ] as const)(
    'checks the exact sequential clock boundary (perSide=%s)',
    (perSide, minimum) => {
      const c = contextFor();
      const base = qualitySession('clock', [timedHold(20, perSide)]);
      const candidate = (clock: number): GeneratedWorkoutPlanV2Candidate =>
        qualityCandidate([
          {
            ...base,
            blocks: [
              {
                ...base.blocks[0],
                work: {
                  format: 'ROUNDS',
                  rounds: 2,
                  intervalSeconds: null,
                  durationSeconds: clock,
                  movementActivityKeys: ['hold'],
                },
              },
            ],
          },
        ]);
      expect(
        workoutExecutableProgrammingIssues(
          candidate(minimum * 2),
          c,
          strategy.build(c, 13),
        ),
      ).toEqual([]);
      expect(
        workoutExecutableProgrammingIssues(
          candidate(minimum * 2 - 1),
          c,
          strategy.build(c, 13),
        ),
      ).toContainEqual(
        expect.objectContaining({ code: 'WORK_STRUCTURE_INVALID' }),
      );
    },
  );
  it('does not hide an unconfirmed support in adaptation prose or reject box breathing', () => {
    const c = contextFor();
    const base = qualityCandidate([qualitySession('one', [strength()])]);
    expect(
      workoutExecutableProgrammingIssues(
        { ...base, adaptationRules: ['Use uma cadeira para facilitar.'] },
        c,
        strategy.build(c, 13),
      ),
    ).toContainEqual(
      expect.objectContaining({
        path: 'adaptationRules.0',
        reason: 'UNCONFIRMED_HOME_SUPPORT',
      }),
    );
    expect(
      workoutExecutableProgrammingIssues(
        { ...base, adaptationRules: ['Respiração em caixa com calma.'] },
        c,
        strategy.build(c, 13),
      ),
    ).toEqual([]);
  });
  it('allows a coherent conditional set increase at its exact arithmetic bound, rejects a contradictory one', () => {
    const c = contextFor();
    const base = qualityCandidate([
      qualitySession('one', [{ ...strength(), sets: 10 }]),
    ]);
    const progression = [
      {
        ruleKey: 'one-variable',
        state: 'PROGRESS' as const,
        maximumChangePercent: 10,
        conditionCode: 'SESSIONS_COMPLETED_AND_TOLERATED',
        actionCode: 'aumentar_1_serie',
      },
    ];
    expect(
      workoutExecutableProgrammingIssues(
        { ...base, progression },
        c,
        strategy.build(c, 13),
      ),
    ).toEqual([]);
    expect(
      workoutExecutableProgrammingIssues(
        {
          ...base,
          progression: [{ ...progression[0], maximumChangePercent: 9 }],
        },
        c,
        strategy.build(c, 13),
      ),
    ).toContainEqual(
      expect.objectContaining({
        reason: 'EXPLICIT_SET_INCREMENT_EXCEEDS_DECLARED_PERCENT',
      }),
    );
  });
  it('accepts an authored safe bodyweight program after full validation, not as evidence of provider quality', () => {
    const c = contextFor();
    const s = strategy.build(c, 13);
    const base = canonical();
    const safe = {
      ...base,
      progression: [],
      substitutions: [],
      sessions: base.sessions.map((session) => ({
        ...session,
        blocks: session.blocks.map((block) => ({
          ...block,
          work: null,
          activities: block.activities.map((activity) => {
            const common = {
              ...activity,
              intensity: 'MODERATE' as const,
              name: 'Movimento corporal controlado',
              instruction: 'Execute no chão, com controle e pausas.',
            };
            if (activity.kind === 'STRENGTH')
              return {
                ...common,
                kind: 'STRENGTH' as const,
                sets: 2,
                restSeconds: 45,
                repetitions: '8',
                prescription: {
                  execution: {
                    kind: 'COUNT' as const,
                    minimum: 8,
                    maximum: 8,
                    perSide: false,
                    alternating: false,
                  },
                  effort: { kind: 'RPE' as const, value: 5 },
                  load: null,
                  enduranceMetrics: [],
                },
              };
            return {
              ...activity,
              name: 'Marcha no lugar',
              instruction: 'Marche no chão com controle.',
              alerts: [],
              intensity: 'MODERATE' as const,
              rounds: 1,
              durationSeconds: 60,
              workSeconds: 60,
              recoverySeconds: null,
              prescription: {
                execution: null,
                effort: { kind: 'RPE' as const, value: 5 },
                load: null,
                enduranceMetrics: [],
              },
            };
          }),
        })),
      })),
    };
    expect(
      validator
        .validate(safe, c, s, true, true, true, true, true)
        .issues.filter((i) => i.severity === 'ERROR'),
    ).toEqual([]);
  });
});
