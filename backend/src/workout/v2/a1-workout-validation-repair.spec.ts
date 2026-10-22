import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import { WorkoutDraftCompilationError } from './workout-v14.compiler';
import { workoutDraftActivitySeconds } from './workout-draft-timing.policy';
import { v14Resistance } from './workout-v14.fixtures';
import { workoutPrescriptionIssues } from './workout-prescription.policy';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import type {
  GeneratedWorkoutPlanV2Candidate,
  WorkoutActivityV2,
} from './workout-plan-v2.contract';
import {
  NATIVE_EXECUTION_REPAIR,
  nativeExecutionRepairReference,
  persistedNativeExecutionRepairReference,
  matchesNativeExecutionRepair,
} from './workout-native-execution-repair.policy';
import { isWorkoutV15FallbackOrigin } from './workout-fallback-origin.policy';
import {
  workoutSchemaForAuthorizedEquipment,
  WORKOUT_PLANNING_V2_PROMPT_V12,
} from './workout-planning-v2.prompt.definition';
import Ajv from 'ajv';

function compilationError(run: () => unknown): WorkoutDraftCompilationError {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof WorkoutDraftCompilationError) return error;
    throw error;
  }
  throw new Error('Expected rejected proposal');
}

function replaceActivity(
  candidate: GeneratedWorkoutPlanV2Candidate,
  key: string,
  change: (activity: WorkoutActivityV2) => WorkoutActivityV2,
): GeneratedWorkoutPlanV2Candidate {
  return {
    ...candidate,
    sessions: candidate.sessions.map((session) => ({
      ...session,
      blocks: session.blocks.map((block) => ({
        ...block,
        activities: block.activities.map((activity) =>
          activity.activityKey === key ? change(activity) : activity,
        ),
      })),
    })),
  };
}

describe('A1: precise validation and bounded recovery, no external provider', () => {
  it('reports the actual sum and cap without changing the rejected cooldown', () => {
    const f = weeklyProgramFixture('HOME');
    const slot = f.program.slots.session_1;
    if (!slot.cooldown) throw new Error('Missing cooldown fixture');
    const cap = f.blueprint.slots[0].phases.cooldown!;
    const activity = slot.cooldown.activities[0];
    if (activity.kind === 'RESISTANCE')
      throw new Error('Expected timed preparation');
    const bad = {
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          cooldown: {
            ...slot.cooldown,
            budgetSeconds: cap,
            activities: [
              { ...activity, seconds: cap - 60 },
              { ...activity, seconds: 120 },
            ],
          },
        },
      },
    };
    const before = JSON.stringify(bad);
    const error = compilationError(() =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(bad),
        f.context,
        f.strategy,
        f.blueprint,
      ),
    );
    expect(error.validation.issues).toContainEqual(
      expect.objectContaining({
        path: 'session_1.cooldown',
        reason: 'DOSE_EXCEEDS_AUTHORED_BUDGET',
        details: {
          observed: cap + 60,
          maximum: cap,
          unit: 'SECONDS',
          activitySeconds: [cap - 60, 120],
          repetitions: 1,
        },
      }),
    );
    expect(JSON.stringify(bad)).toBe(before);
    const repaired = {
      ...bad,
      slots: {
        ...bad.slots,
        session_1: {
          ...bad.slots.session_1,
          cooldown: {
            ...bad.slots.session_1.cooldown,
            activities: [
              { ...activity, seconds: cap - 60 },
              { ...activity, seconds: 60 },
            ],
          },
        },
      },
    };
    expect(() =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(repaired),
        f.context,
        f.strategy,
        f.blueprint,
      ),
    ).not.toThrow();
  });

  it('counts upper timed doses, both sides and all inter-set rests, without inventing repetition cadence', () => {
    const resistance = v14Resistance('Exercício sintético', 'CORE', 3);
    if (resistance.kind !== 'RESISTANCE')
      throw new Error('Missing resistance fixture');
    expect(
      workoutDraftActivitySeconds({
        ...resistance,
        restSeconds: 60,
        dose: {
          unit: 'SECONDS',
          minimum: 30,
          maximum: 45,
          laterality: 'PER_SIDE',
        },
      }),
    ).toBe(390);
    expect(
      workoutDraftActivitySeconds({
        ...resistance,
        restSeconds: 60,
        dose: {
          unit: 'COUNT',
          minimum: 8,
          maximum: 12,
          laterality: 'PER_SIDE',
        },
      }),
    ).toBe(120);
  });

  it('explains why one additional set exceeds a 10 percent contextual cap', () => {
    const f = weeklyProgramFixture('HOME');
    const slot = f.program.slots.session_1;
    const first = slot.main.activities[0];
    if (first.kind !== 'RESISTANCE')
      throw new Error('Missing strength fixture');
    const bad = {
      ...f.program,
      slots: {
        ...f.program.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: [
              {
                ...first,
                sets: 3,
                progression: [
                  {
                    state: 'PROGRESS' as const,
                    metric: 'SETS' as const,
                    change: 1,
                    condition:
                      'Somente após sessões toleradas e recuperação adequada',
                  },
                ],
              },
              ...slot.main.activities.slice(1),
            ],
          },
        },
      },
    };
    const error = compilationError(() =>
      compileWorkoutWeeklyProgram(
        JSON.stringify(bad),
        f.context,
        f.strategy,
        f.blueprint,
      ),
    );
    const issue = error.validation.issues.find(
      (i) => i.reason === 'SCOPED_INCREASE_EXCEEDS_CAP',
    );
    expect(issue?.details).toMatchObject({
      base: 3,
      maximum: 10,
      maximumChange: 0.3,
      unit: 'PERCENT',
    });
    expect(issue?.details?.observed).toBeCloseTo(100 / 3);
  });

  function nativeConflict() {
    const f = weeklyProgramFixture('HOME');
    const original = new WorkoutPlanV2Parser().parse(
      JSON.stringify(
        compileWorkoutWeeklyProgram(
          JSON.stringify(f.program),
          f.context,
          f.strategy,
          f.blueprint,
        ),
      ),
    );
    const block = original.sessions[0].blocks[0];
    const native = block.activities[0];
    if (native.kind !== 'TIMED') throw new Error('Expected native clock');
    const bad = replaceActivity(original, native.activityKey, (activity) => ({
      ...activity,
      prescription: {
        execution: {
          kind: 'COUNT',
          minimum: 10,
          maximum: 10,
          perSide: false,
          alternating: false,
        },
        load: null,
        effort: null,
        enduranceMetrics: [],
      },
    }));
    const badActivity = bad.sessions[0].blocks[0].activities[0];
    const issues = workoutPrescriptionIssues(
      badActivity,
      block,
      f.context,
      f.strategy,
    );
    return { f, bad, issues, native };
  }

  it('lets the model replace only the conflicting redundant dose and preserves the native clock', () => {
    const { f, bad, issues, native } = nativeConflict();
    expect(issues).toContainEqual(
      expect.objectContaining({
        reason: 'EXECUTION_KIND_CONFLICT',
        details: {
          observed: 'COUNT',
          expected: null,
          maximum: native.durationSeconds,
          unit: 'SECONDS',
        },
      }),
    );
    const reference = nativeExecutionRepairReference(bad, issues);
    expect(reference).not.toBeNull();
    expect(reference?.sessions[0].blocks[0].activities[0]).toMatchObject({
      durationSeconds: native.durationSeconds,
      prescription: { execution: null },
    });
    if (!reference) throw new Error('Missing repair reference');
    expect(
      new WorkoutPlanV2Validator().validate(
        reference,
        f.context,
        f.strategy,
        true,
        true,
        true,
      ).status,
    ).not.toBe('INVALID');
    const changedDose = replaceActivity(
      reference,
      native.activityKey,
      (activity) =>
        activity.kind === 'TIMED'
          ? { ...activity, durationSeconds: 600 }
          : activity,
    );
    expect(matchesNativeExecutionRepair(reference, changedDose)).toBe(false);
    const changedName = { ...reference, title: 'Outra decisão não solicitada' };
    expect(matchesNativeExecutionRepair(reference, changedName)).toBe(false);
    expect(
      bad.sessions[0].blocks[0].activities[0].prescription?.execution?.kind,
    ).toBe('COUNT');
    const persisted = JSON.stringify({
      repair: {
        contract: NATIVE_EXECUTION_REPAIR,
        originalCandidate: bad,
        validationIssues: issues,
      },
    });
    expect(persistedNativeExecutionRepairReference(persisted)).toEqual(
      reference,
    );
    expect(persistedNativeExecutionRepairReference('{')).toBeNull();
    expect(
      persistedNativeExecutionRepairReference(
        JSON.stringify({
          repair: { originalCandidate: bad, validationIssues: issues },
        }),
      ),
    ).toBeNull();
    expect(
      nativeExecutionRepairReference(bad, [
        ...issues,
        {
          code: 'LIMITATION_CONFLICT',
          severity: 'ERROR',
          path: native.activityKey,
        },
      ]),
    ).toBeNull();
  });

  it('prevents a second execution dose in new V12 native activity schemas', () => {
    const { f, bad } = nativeConflict();
    const schema = workoutSchemaForAuthorizedEquipment(
      f.strategy.authorizedEquipment,
      WORKOUT_PLANNING_V2_PROMPT_V12,
      f.strategy,
    ).schema;
    const validate = new Ajv({ allErrors: true }).compile(schema);
    expect(validate(bad)).toBe(false);
    const corrected = replaceActivity(
      bad,
      bad.sessions[0].blocks[0].activities[0].activityKey,
      (activity) => ({
        ...activity,
        prescription: activity.prescription
          ? { ...activity.prescription, execution: null }
          : null,
      }),
    );
    expect(validate(corrected)).toBe(true);
  });

  it('binds fallback provenance to the same user, operation and request', () => {
    const identity = {
      userId: 'synthetic-user',
      operationKey: 'synthetic-operation',
      requestId: 'synthetic-request',
    };
    const origin = { revision: 'V15_FALLBACK_V1', ...identity };
    expect(isWorkoutV15FallbackOrigin(origin, identity)).toBe(true);
    for (const change of [
      { userId: 'other' },
      { operationKey: 'other' },
      { requestId: 'other' },
      { requestId: undefined },
    ])
      expect(
        isWorkoutV15FallbackOrigin(origin, { ...identity, ...change }),
      ).toBe(false);
    expect(isWorkoutV15FallbackOrigin(undefined, identity)).toBe(false);
  });
});
