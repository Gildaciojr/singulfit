import {
  compileWorkoutWeeklyProgram,
  WEEKLY_PROGRESSION_TEXT_REPAIR_GUIDANCE,
  WEEKLY_RUNNING_TEXT_REPAIR_GUIDANCE,
} from './workout-weekly-program.compiler';
import {
  DURABLE_TEXT_REVISION,
  DurableTextPendingError,
} from '../../ai/durable-text-operation.contract';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import type { GeneratedWorkoutPlanV2Candidate } from './workout-plan-v2.contract';
import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import { AIJobStatus, AIJobType, FitnessGoal } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { AIService } from '../../ai/ai.service';
import { GenerateWorkoutPlanV2InputBuilder } from './generate-workout-plan-v2-input.builder';
import {
  routingSnapshot,
  knownDatum,
  unknownDatum,
} from '../../conversation/tests/conversation-routing.fixtures';
import { WorkoutPlanningEngineV2Service } from './workout-planning-engine-v2.service';
import { WorkoutArtifactResolverService } from './workout-artifact-resolver.service';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import { WorkoutPlanningReadinessService } from './workout-planning-readiness.service';
import { WorkoutPlanningSafetyService } from './workout-planning-safety.service';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import type { WorkoutPromptActivationService } from './workout-prompt-activation.service';
import {
  v14Fixture,
  V14_SCENARIOS,
  type V14Scenario,
} from './workout-v14.fixtures';
import {
  WORKOUT_PLANNING_V2_PROMPT,
  WORKOUT_PLANNING_V2_PROMPT_V13,
  WORKOUT_PLANNING_V2_PROMPT_V12,
  WORKOUT_PLANNING_V2_PROMPT_V14,
} from './workout-planning-v2.prompt.definition';

async function subject(
  outputs: readonly string[],
  scenario: V14Scenario = 'HOME',
  realPreparation = false,
) {
  const { context, draft } = v14Fixture(scenario);
  const strategy = new WorkoutPlanningStrategyService().build(context, 14);
  const base = routingSnapshot();
  const t = context.training;
  const requests: Record<V14Scenario, string> = {
    HOME: 'Gere meu treino em casa para emagrecer 3x, segunda quarta sexta',
    GYM_SPLIT:
      'Gere meu treino de musculação para hipertrofia 3x, segunda quarta sexta. A peito e tríceps, B costas e bíceps, C pernas',
    GYM_BEGINNER:
      'Gere meu treino de musculação para força 3x, terça quinta sábado, sou iniciante',
    CROSSFIT:
      'Gere meu treino de crossfit para condicionamento 3x, segunda quarta sexta, com scaling iniciante',
    RUNNING:
      'Quero completar 5 km. Monte meu treino de corrida de rua 3x, terça quinta sábado. Já corro 1 km contínuo',
    WALKING:
      'Gere meu treino de caminhada para saúde 3x, segunda quarta sexta. Sem corrida',
  };
  const snapshot = {
    ...base,
    training: {
      ...base.training,
      primaryGoal:
        scenario === 'HOME'
          ? knownDatum(FitnessGoal.WEIGHT_LOSS)
          : scenario === 'GYM_SPLIT'
            ? knownDatum(FitnessGoal.MUSCLE_GAIN)
            : base.training.primaryGoal,
      preferredModality: knownDatum(draft.modality),
      experienceLevel:
        t.experience.status === 'NOT_SET'
          ? unknownDatum<string>()
          : knownDatum(t.experience.value),
      environment:
        t.environment.status === 'NOT_SET'
          ? unknownDatum<string>()
          : knownDatum(t.environment.value),
      weeklyFrequency: knownDatum(3),
      sessionDurationMinutes:
        t.sessionDurationMinutes.status === 'NOT_SET'
          ? unknownDatum<number>()
          : knownDatum(t.sessionDurationMinutes.value),
      availableEquipment:
        scenario === 'HOME'
          ? unknownDatum<readonly string[]>()
          : knownDatum(strategy.authorizedEquipment),
      targetDistanceKm:
        scenario === 'RUNNING' ? knownDatum(5) : unknownDatum<number>(),
      currentRunningDistanceKm:
        scenario === 'RUNNING' ? knownDatum(1) : unknownDatum<number>(),
    },
    routine: {
      ...base.routine,
      availableTrainingDays: knownDatum(draft.sessions.map((s) => s.weekday)),
    },
    restrictions: { ...base.restrictions, physicalLimitations: knownDatum([]) },
  };
  const input = (
    await new GenerateWorkoutPlanV2InputBuilder({} as never, {} as never).build(
      {
        userId: 'synthetic-v14',
        profileId: 'synthetic-profile',
        snapshot,
        currentMessage: requests[scenario],
        requestId: 'distinct-v14-operation',
        referenceDate: new Date('2026-10-16T12:00:00Z'),
      },
    )
  ).generationInput;
  const job = {
    id: 'job-v14',
    promptVersionId: 'prompt-v14',
    promptVersion: {
      name: String(WORKOUT_PLANNING_V2_PROMPT.name),
      version: Number(WORKOUT_PLANNING_V2_PROMPT.version),
      prompt: String(WORKOUT_PLANNING_V2_PROMPT.instructions),
    },
    status: AIJobStatus.PENDING,
    result: null,
    leaseExpiresAt: null,
  };
  let creates = 0;
  const response = (text: string) => ({
    outputText: text,
    responseId: `offline-${++creates}`,
    model: 'offline-only',
    promptTokens: 100,
    completionTokens: 200,
    totalTokens: 300,
  });
  const failJob = jest.fn().mockResolvedValue(undefined);
  const findWorkoutOperation = jest.fn().mockResolvedValue(null);
  const createStandaloneJob = jest.fn().mockResolvedValue(job);
  const repairs: string[] = [];
  const runTextJob = jest.fn(
    (_id: string, options: Parameters<AIService['runTextJob']>[1]) => {
      const initial = response(outputs[0]);
      const repair = options?.repairInput?.(initial);
      if (repair) repairs.push(repair);
      const final = repair ? response(outputs[1] ?? outputs[0]) : initial;
      return Promise.resolve({
        ...final,
        providerCalls: repair ? 2 : 1,
        providerAttempts: repair ? [initial, final] : [initial],
      });
    },
  );
  const ai = {
    findWorkoutOperation,
    createStandaloneJob,
    runTextJob,
    failJob,
    enqueueWorkoutCompletion: jest.fn().mockResolvedValue(undefined),
  } as unknown as AIService;
  const activation = {
    ensureActive: jest.fn().mockResolvedValue(undefined),
    isV15Authorized: jest.fn((userId: string) => userId === input.userId),
  };
  const engine = new WorkoutPlanningEngineV2Service(
    new WorkoutArtifactResolverService(),
    new WorkoutPlanningReadinessService(),
    new WorkoutPlanningContextBuilder(),
    new WorkoutPlanningStrategyService(),
    new WorkoutPlanningSafetyService(),
    new WorkoutPlanV2Validator(),
    ai,
    undefined,
    activation as unknown as WorkoutPromptActivationService,
  );
  if (!realPreparation)
    jest.spyOn(engine, 'prepare').mockReturnValue({
      resolution: {
        status: 'RESOLVED',
        artifactType: 'WEEKLY_PLAN',
        modality: 'HOME_WORKOUT',
        reason: 'EXPLICIT_REQUEST',
      },
      context,
      strategy,
      readiness: {
        status: 'READY',
        artifactType: 'WEEKLY_PLAN',
        modality: 'HOME_WORKOUT',
        executionLevel: 'FULL_PLAN',
        availableFields: [],
        missingFields: [],
        requiredFields: [],
        confirmationRequiredFields: [],
        safetyFlags: [],
      },
      safety: { outcome: 'ALLOWED', reasonCodes: [] },
    });
  return {
    engine,
    input,
    draft,
    job,
    runTextJob,
    failJob,
    findWorkoutOperation,
    createStandaloneJob,
    activation,
    repairs,
    creates: () => creates,
  };
}
describe('V15 weekly slots engine admission, bounded repair and historical routing, offline', () => {
  it('rejects an incoherent AIJob prompt before any provider attempt', async () => {
    const s = await subject(
      [JSON.stringify(weeklyProgramFixture('HOME').program)],
      'HOME',
      true,
    );
    s.createStandaloneJob.mockResolvedValue({
      ...s.job,
      promptVersion: {
        name: WORKOUT_PLANNING_V2_PROMPT_V12.name,
        version: 12,
        prompt: WORKOUT_PLANNING_V2_PROMPT_V12.instructions,
      },
    });
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
      'WORKOUT_PROMPT_VERSION_MISMATCH',
    );
    expect(s.runTextJob).not.toHaveBeenCalled();
    expect(s.creates()).toBe(0);
  });
  it('keeps simultaneous authorized V15 and unauthorized V12 accounts isolated on one engine', async () => {
    const s = await subject(
      [JSON.stringify(weeklyProgramFixture('HOME').program)],
      'HOME',
      true,
    );
    const template = await s.engine.generateCandidate(s.input);
    const response = await s.runTextJob.mock.results[0].value;
    const other = 'synthetic-unauthorized';
    s.createStandaloneJob.mockImplementation(
      (request: { userId: string; promptName: string }) =>
        Promise.resolve({
          ...s.job,
          id: request.userId,
          promptVersion:
            request.userId === other
              ? {
                  name: WORKOUT_PLANNING_V2_PROMPT_V12.name,
                  version: 12,
                  prompt: WORKOUT_PLANNING_V2_PROMPT_V12.instructions,
                }
              : s.job.promptVersion,
        }),
    );
    s.runTextJob.mockImplementation((jobId, options) => {
      const result = {
        ...response,
        outputText:
          jobId === other
            ? template.storedResult.candidateOutput
            : JSON.stringify(weeklyProgramFixture('HOME').program),
      };
      expect(options.repairInput?.(result)).toBeNull();
      return Promise.resolve(result);
    });
    if (!s.input.currentRequest) throw new Error('CURRENT_REQUEST_REQUIRED');
    const [allowed, denied] = await Promise.all([
      s.engine.generateCandidate({
        ...s.input,
        currentRequest: {
          ...s.input.currentRequest,
          requestId: 'parallel-allowed',
        },
      }),
      s.engine.generateCandidate({
        ...s.input,
        userId: other,
        currentRequest: {
          ...s.input.currentRequest,
          requestId: 'parallel-denied',
        },
      }),
    ]);
    expect(allowed.aiJobId).toBe(s.input.userId);
    expect(denied.aiJobId).toBe(other);
    expect(allowed.operationKey).not.toBe(denied.operationKey);
    expect(allowed.storedResult.generationContract).toBe('WEEKLY_SLOTS_V15');
    expect(denied.storedResult.generationContract).not.toBe('WEEKLY_SLOTS_V15');
    expect(s.createStandaloneJob).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: other,
        promptName: WORKOUT_PLANNING_V2_PROMPT_V12.name,
      }),
    );
    expect(s.createStandaloneJob).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: s.input.userId,
        promptName: WORKOUT_PLANNING_V2_PROMPT.name,
      }),
    );
  });
  it('preserves the canonical V15 identity without requestId after revocation', async () => {
    const s = await subject(
      [JSON.stringify(weeklyProgramFixture('HOME').program)],
      'HOME',
      true,
    );
    const input = { ...s.input, currentRequest: undefined };
    const first = await s.engine.generateCandidate(input);
    s.activation.isV15Authorized.mockReturnValue(false);
    s.findWorkoutOperation.mockImplementation((_user: string, key: string) =>
      Promise.resolve(
        key === first.operationKey
          ? {
              ...s.job,
              status: AIJobStatus.COMPLETED,
              result: first.storedResult,
            }
          : null,
      ),
    );
    const replay = await s.engine.generateCandidate(input);
    expect(replay.status).toBe('ALREADY_COMPLETED');
    expect(replay.operationKey).toBe(first.operationKey);
    expect(s.runTextJob).toHaveBeenCalledTimes(1);
    expect(s.createStandaloneJob).toHaveBeenCalledTimes(1);
  });
  it('keeps a completed V15 operation on replay after authorization is revoked', async () => {
    const s = await subject(
      [JSON.stringify(weeklyProgramFixture('HOME').program)],
      'HOME',
      true,
    );
    const initial = await s.engine.generateCandidate(s.input);
    s.activation.isV15Authorized.mockReturnValue(false);
    const stored = {
      ...s.job,
      userId: s.input.userId,
      status: AIJobStatus.COMPLETED,
      result: initial.storedResult,
    };
    const before = JSON.stringify(stored);
    s.findWorkoutOperation.mockImplementation((userId: string, key: string) =>
      Promise.resolve(
        userId === s.input.userId && key === initial.operationKey
          ? stored
          : null,
      ),
    );
    const replay = await s.engine.generateCandidate(s.input);
    expect(replay.status).toBe('ALREADY_COMPLETED');
    expect(replay.operationKey).toBe(initial.operationKey);
    expect(replay.output.sessions).toEqual(initial.output.sessions);
    expect(replay.storedResult).toEqual(initial.storedResult);
    expect(s.createStandaloneJob).toHaveBeenCalledTimes(1);
    expect(s.runTextJob).toHaveBeenCalledTimes(1);
    expect(s.failJob).not.toHaveBeenCalled();
    expect(JSON.stringify(stored)).toBe(before);
  });
  it.each([AIJobStatus.PENDING, AIJobStatus.PROCESSING, AIJobStatus.FAILED])(
    'preserves revoked V15 %s identity without creating V12 or reopening terminal jobs',
    async (status) => {
      const s = await subject(
        [JSON.stringify(weeklyProgramFixture('HOME').program)],
        'HOME',
        true,
      );
      const initial = await s.engine.generateCandidate(s.input);
      const request = s.runTextJob.mock.calls[0][1];
      const previousResponse = await s.runTextJob.mock.results[0].value;
      const result = {
        durableTextOperation: {
          revision: 'workout-v9-background-v1',
          requestInput: request.input,
          executionContext: request.executionContext,
          deadlineAt: new Date(Date.now() + 600000).toISOString(),
          attempts: [],
          repairInput: null,
          initialValidated: false,
          accountingIssue: null,
        },
      };
      const stored = {
        ...s.job,
        userId: s.input.userId,
        status,
        result,
        leaseExpiresAt: new Date(Date.now() + 600000),
      };
      const before = JSON.stringify(stored);
      s.activation.isV15Authorized.mockReturnValue(false);
      s.findWorkoutOperation.mockImplementation(
        (_userId: string, key: string) =>
          Promise.resolve(key === initial.operationKey ? stored : null),
      );
      s.runTextJob.mockResolvedValue(previousResponse);
      if (status === AIJobStatus.PENDING) {
        const resumed = await s.engine.generateCandidate(s.input);
        expect(resumed.aiJobId).toBe(stored.id);
        expect(resumed.operationKey).toBe(initial.operationKey);
        expect(s.runTextJob.mock.calls.at(-1)?.[1].jsonSchema?.name).toBe(
          'workout_weekly_program_v15',
        );
        expect(s.creates()).toBe(1);
      } else
        await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
          status === AIJobStatus.FAILED ? 'já falhou' : 'recoverable',
        );
      expect(s.createStandaloneJob).toHaveBeenCalledTimes(1);
      expect(s.failJob).not.toHaveBeenCalled();
      expect(JSON.stringify(stored)).toBe(before);
    },
  );
  it('uses V12 for a fresh operation after revocation, with no weekly compiler contract', async () => {
    const s = await subject(
      [JSON.stringify(weeklyProgramFixture('HOME').program)],
      'HOME',
      true,
    );
    const initial = await s.engine.generateCandidate(s.input);
    s.activation.isV15Authorized.mockReturnValue(false);
    s.createStandaloneJob.mockResolvedValue({
      ...s.job,
      promptVersion: {
        ...WORKOUT_PLANNING_V2_PROMPT_V12,
        prompt: WORKOUT_PLANNING_V2_PROMPT_V12.instructions,
      },
    });
    const response = await s.runTextJob.mock.results[0].value;
    s.runTextJob.mockResolvedValue({
      ...response,
      outputText: initial.storedResult.candidateOutput,
    });
    if (!s.input.currentRequest) throw new Error('CURRENT_REQUEST_REQUIRED');
    const next = await s.engine.generateCandidate({
      ...s.input,
      currentRequest: {
        ...s.input.currentRequest,
        requestId: 'new-v12-after-revocation',
      },
    });
    expect(next.operationKey).not.toBe(initial.operationKey);
    expect(s.createStandaloneJob.mock.calls.at(-1)?.[0]).toMatchObject({
      promptName: WORKOUT_PLANNING_V2_PROMPT_V12.name,
    });
    const request = s.runTextJob.mock.calls.at(-1)?.[1];
    expect(request?.jsonSchema?.name).toBe(
      WORKOUT_PLANNING_V2_PROMPT_V12.schema.name,
    );
    expect(JSON.parse(request?.input ?? '{}')).not.toHaveProperty(
      'weeklyBlueprint',
    );
  });
  it.each([
    WORKOUT_PLANNING_V2_PROMPT_V12,
    WORKOUT_PLANNING_V2_PROMPT_V13,
    WORKOUT_PLANNING_V2_PROMPT_V14,
  ])(
    'reuses explicit historical V$version without activation, provider calls or conversion',
    async (definition) => {
      const s = await subject(
        [JSON.stringify(weeklyProgramFixture('HOME').program)],
        'HOME',
        true,
      );
      const initial = await s.engine.generateCandidate(s.input);
      const key = `workout-planning-v2:${createHash('sha256').update(`${s.input.userId}:${definition.version}:ai-first-v10-weekday-v1:request:${s.input.currentRequest?.requestId}`).digest('hex')}`;
      const stored = {
        ...s.job,
        status: AIJobStatus.COMPLETED,
        promptVersion: { ...definition, prompt: definition.instructions },
        result: {
          candidateOutput: initial.storedResult.candidateOutput,
          model: 'historical-offline',
        },
      };
      const before = JSON.stringify(stored);
      s.activation.isV15Authorized.mockReturnValue(false);
      s.activation.ensureActive.mockClear();
      s.findWorkoutOperation.mockImplementation(
        (_user: string, operation: string) =>
          Promise.resolve(operation === key ? stored : null),
      );
      const replay = await s.engine.generateCandidate(s.input);
      expect(replay.status).toBe('ALREADY_COMPLETED');
      expect(replay.operationKey).toBe(key);
      expect(s.runTextJob).toHaveBeenCalledTimes(1);
      expect(s.createStandaloneJob).toHaveBeenCalledTimes(1);
      expect(s.activation.ensureActive).not.toHaveBeenCalled();
      expect(JSON.stringify(stored)).toBe(before);
    },
  );
  it('completes beginner HOME with a clearly labelled duration proposal when the safe profile lacks time', async () => {
    const f = weeklyProgramFixture('HOME');
    const program = JSON.parse(JSON.stringify(f.program)) as typeof f.program;
    for (const slot of Object.values(program.slots)) {
      Object.assign(slot.main, { budgetSeconds: 840 });
      for (const [block, seconds] of [[slot.warmup, 240], [slot.cooldown, 120]] as const) {
        if (!block) throw new Error('missing preparation phase');
        Object.assign(block, {budgetSeconds: seconds});
        Object.assign(block.activities[0], {seconds});
      }
    }
    const s = await subject([JSON.stringify(program)], 'HOME', true);
    const input = {
      ...s.input,
      snapshot: {
        ...s.input.snapshot,
        training: {
          ...s.input.snapshot.training,
          sessionDurationMinutes: unknownDatum<number>(),
        },
      },
      recognizedContext: {
        ...s.input.recognizedContext,
        sessionDurationMinutes: { status: 'NOT_SET' as const },
      },
    };
    const result = await s.engine.generateCandidate(input);
    expect(result.output.strategy.sessionDurationMinutes).toEqual({
      status: 'INFERRED',
      value: 20,
    });
    expect(
      result.output.adaptationRules.some((rule) =>
        rule.includes('Duração proposta ajustável'),
      ),
    ).toBe(true);
    expect(input.snapshot.training.sessionDurationMinutes.status).toBe(
      'UNKNOWN',
    );
    expect(s.creates()).toBe(1);
  });
  it.each(V14_SCENARIOS)(
    'executes %s through the actual input builder, readiness and context without extra profile questions',
    async (scenario) => {
      const draft = weeklyProgramFixture(scenario).program;
      const s = await subject([JSON.stringify(draft)], scenario, true);
      const prepared = s.engine.prepare(s.input);
      expect(prepared.readiness?.missingFields).toEqual([]);
      expect(prepared.readiness?.confirmationRequiredFields).toEqual([]);
      for (const field of [
        'experience',
        'sessionDurationMinutes',
        'environment',
        'equipment',
        'weeklyFrequency',
        'currentRunningDistanceKm',
        'targetDistanceKm',
      ] as const) {
        const effective = prepared.context?.training[field];
        expect(prepared.context?.resolvedFacts?.[field].value).toEqual(
          effective?.status === 'NOT_SET' ? null : effective?.value,
        );
      }
      expect(prepared.context?.resolvedFacts?.modality.value).toBe(
        v14Fixture(scenario).draft.modality,
      );
      const result = await s.engine.generateCandidate(s.input);
      expect(result.output.sessions.map((session) => session.weekday)).toEqual(
        weeklyProgramFixture(scenario).blueprint.slots.map(
          (slot) => slot.weekday,
        ),
      );
      expect(result.output.sessions).toHaveLength(3);
      expect(s.creates()).toBe(1);
      if (scenario === 'HOME') {
        expect(s.input.snapshot.training.availableEquipment.status).toBe(
          'UNKNOWN',
        );
        expect(result.output.strategy.authorizedEquipment).toEqual([
          'BODYWEIGHT',
        ]);
      }
    },
  );
  it('runs draft -> compile -> validator and stores V2 plus original draft for replay', async () => {
    const draft = weeklyProgramFixture('HOME').program;
    const s = await subject([JSON.stringify(draft)]);
    const result = await s.engine.generateCandidate(s.input);
    expect(result.output.sessions).toHaveLength(3);
    expect(result.storedResult.generationContract).toBe('WEEKLY_SLOTS_V15');
    expect(result.storedResult.draftOutput).toBe(JSON.stringify(draft));
    expect(JSON.parse(result.storedResult.candidateOutput)).toHaveProperty(
      'artifactType',
      'WEEKLY_PLAN',
    );
    expect(result.storedResult.executionAudit).toMatchObject({
      providerCalls: 1,
      repairAttempted: false,
    });
    expect(s.runTextJob.mock.calls[0][1]?.jsonSchema?.name).toBe(
      'workout_weekly_program_v15',
    );
    expect(s.failJob).not.toHaveBeenCalled();
  });
  it('permits one parser/structural repair and revalidates the complete replacement', async () => {
    const s = await subject([
      '{',
      JSON.stringify(weeklyProgramFixture('HOME').program),
    ]);
    const result = await s.engine.generateCandidate(s.input);
    expect(result.storedResult.executionAudit).toMatchObject({
      providerCalls: 2,
      repairAttempted: true,
    });
    expect(s.creates()).toBe(2);
  });
  it('replays a completed V14 from its compiled V2 document without another provider call', async () => {
    const s = await subject([
      JSON.stringify(weeklyProgramFixture('HOME').program),
    ]);
    const initial = await s.engine.generateCandidate(s.input);
    s.createStandaloneJob.mockResolvedValue({
      ...s.job,
      status: AIJobStatus.COMPLETED,
      result: initial.storedResult,
    });
    const replay = await s.engine.generateCandidate(s.input);
    expect(replay.status).toBe('ALREADY_COMPLETED');
    expect(replay.output.sessions).toEqual(initial.output.sessions);
    expect(replay.completion).toBeNull();
    expect(s.creates()).toBe(1);
    expect(s.runTextJob).toHaveBeenCalledTimes(1);
  });
  it('fails terminal after the one repair, never runs a third candidate', async () => {
    const s = await subject(['{', '{']);
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow();
    expect(s.creates()).toBe(2);
    expect(s.failJob).toHaveBeenCalledTimes(1);
  });
  it('does not repair or persist a safety violation', async () => {
    const base = weeklyProgramFixture('HOME').program;
    const slot = base.slots.session_1;
    const d = {
      ...base,
      slots: {
        ...base.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: slot.main.activities.map((a) => ({
              ...a,
              effort: { kind: 'RPE' as const, value: 10 },
            })),
          },
        },
      },
    };
    const s = await subject([
      JSON.stringify(d),
      JSON.stringify(weeklyProgramFixture('HOME').program),
    ]);
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow();
    expect(s.creates()).toBe(1);
    expect(s.failJob).toHaveBeenCalledTimes(1);
  });
  it('finds an original V13 terminal operation and never reopens it as V14', async () => {
    const s = await subject([
      JSON.stringify(weeklyProgramFixture('HOME').program),
    ]);
    s.findWorkoutOperation.mockImplementation((_user: string, key: string) => {
      const expected = `workout-planning-v2:${createHash('sha256').update(`${s.input.userId}:13:ai-first-v10-weekday-v1:request:${s.input.currentRequest?.requestId}`).digest('hex')}`;
      return Promise.resolve(
        key === expected
          ? {
              ...s.job,
              type: AIJobType.WORKOUT,
              status: AIJobStatus.FAILED,
              promptVersion: WORKOUT_PLANNING_V2_PROMPT_V13,
            }
          : null,
      );
    });
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
      'já falhou',
    );
    expect(s.createStandaloneJob).not.toHaveBeenCalled();
    expect(s.runTextJob).not.toHaveBeenCalled();
    expect(s.failJob).not.toHaveBeenCalled();
  });
  it('finds a terminal V14 operation without creating a V15 replacement', async () => {
    const s = await subject([
      JSON.stringify(weeklyProgramFixture('HOME').program),
    ]);
    s.findWorkoutOperation.mockImplementation((_user: string, key: string) => {
      const expected = `workout-planning-v2:${createHash('sha256').update(`${s.input.userId}:14:ai-first-v10-weekday-v1:request:${s.input.currentRequest?.requestId}`).digest('hex')}`;
      return Promise.resolve(
        key === expected
          ? {
              ...s.job,
              type: AIJobType.WORKOUT,
              status: AIJobStatus.FAILED,
              promptVersion: {
                ...s.job.promptVersion,
                name: 'workout_planning_v2_v14',
                version: 14,
              },
            }
          : null,
      );
    });
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
      'já falhou',
    );
    expect(s.createStandaloneJob).not.toHaveBeenCalled();
    expect(s.creates()).toBe(0);
  });
  it('repairs an unsupported exercise proposal using only the original authorized equipment', async () => {
    const valid = weeklyProgramFixture('HOME').program,
      slot = valid.slots.session_1;
    const invalid = {
      ...valid,
      slots: {
        ...valid.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: slot.main.activities.map((a) => ({
              ...a,
              instruction: 'Use a parede como apoio.',
            })),
          },
        },
      },
    };
    const s = await subject([JSON.stringify(invalid), JSON.stringify(valid)]);
    const output = await s.engine.generateCandidate(s.input);
    expect(output.output.validation.status).not.toBe('INVALID');
    expect(s.creates()).toBe(2);
    expect(output.output.strategy.authorizedEquipment).toEqual(['BODYWEIGHT']);
    expect(output.storedResult.executionAudit).toMatchObject({
      repairAttempted: true,
      providerCalls: 2,
    });
  });
  // Battery 21/10 (635a094): the crossfit repair saw only the opaque reason
  // PROGRESSION_PUBLIC_TEXT_INVALID and repeated the same condition.
  it('tells the repair how to rewrite an invalid progression condition', async () => {
    const valid = weeklyProgramFixture('HOME').program,
      slot = valid.slots.session_1;
    const invalid = {
      ...valid,
      slots: {
        ...valid.slots,
        session_1: {
          ...slot,
          main: {
            ...slot.main,
            activities: slot.main.activities.map((a, i) =>
              i === 0
                ? {
                    ...a,
                    progression: [
                      {
                        state: 'MAINTAIN' as const,
                        metric: 'REPETITIONS' as const,
                        change: 0,
                        condition: 'Se completar 3/3 séries com RPE ≤ 6',
                      },
                    ],
                  }
                : a,
            ),
          },
        },
      },
    };
    const s = await subject([JSON.stringify(invalid), JSON.stringify(valid)]);
    const output = await s.engine.generateCandidate(s.input);
    expect(output.output.validation.status).not.toBe('INVALID');
    expect(s.repairs).toHaveLength(1);
    expect(s.repairs[0]).toContain('PROGRESSION_PUBLIC_TEXT_INVALID');
    expect(s.repairs[0]).toContain(WEEKLY_PROGRESSION_TEXT_REPAIR_GUIDANCE);
    // Unrelated repairs keep their previous instruction.
    const parser = await subject(['{', JSON.stringify(valid)]);
    await parser.engine.generateCandidate(parser.input);
    expect(parser.repairs[0]).not.toContain(
      WEEKLY_PROGRESSION_TEXT_REPAIR_GUIDANCE,
    );
  });
  it('names the walking field and running term in the repair payload', async () => {
    const valid = weeklyProgramFixture('WALKING').program;
    const invalid = { ...valid, title: 'Semana de caminhada e corrida' };
    const s = await subject(
      [JSON.stringify(invalid), JSON.stringify(valid)],
      'WALKING',
    );
    const output = await s.engine.generateCandidate(s.input);
    expect(output.output.validation.status).not.toBe('INVALID');
    expect(s.repairs).toHaveLength(1);
    const repair = (
      JSON.parse(s.repairs[0]) as {
        repair: {
          instruction: string;
          publicTextFindings?: readonly { field: string; term: string }[];
        };
      }
    ).repair;
    expect(repair.publicTextFindings).toEqual([
      expect.objectContaining({ field: 'title', term: 'corrida' }),
    ]);
    expect(repair.instruction).toContain(WEEKLY_RUNNING_TEXT_REPAIR_GUIDANCE);
    // Other repairs carry no findings.
    const parser = await subject(['{', JSON.stringify(valid)], 'WALKING');
    await parser.engine.generateCandidate(parser.input);
    expect(parser.repairs[0]).not.toContain('publicTextFindings');
  });
});

describe('A3 preserves authored circuit dose for new operations', () => {
  it('asks the model to correct multiple sets per round instead of deleting them', async () => {
    const f = weeklyProgramFixture('CROSSFIT');
    const bad = {
      ...f.program,
      slots: Object.fromEntries(
        Object.entries(f.program.slots).map(([key, slot]) => [
          key,
          {
            ...slot,
            main: {
              ...slot.main,
              activities: slot.main.activities.map((activity) =>
                activity.kind === 'RESISTANCE'
                  ? { ...activity, sets: 3 }
                  : activity,
              ),
            },
          },
        ]),
      ),
    };
    const s = await subject(
      [JSON.stringify(bad), JSON.stringify(f.program)],
      'CROSSFIT',
    );
    const result = await s.engine.generateCandidate(s.input);
    expect(result.output.validation.status).not.toBe('INVALID');
    expect(s.repairs).toHaveLength(1);
    expect(JSON.parse(s.repairs[0]).repair.validationIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'CIRCUIT_DOSE_IS_PER_ROUND',
          details: { observed: 3, maximum: 1, unit: 'SETS' },
        }),
      ]),
    );
    const durable = JSON.parse(
      s.runTextJob.mock.calls[0][1].executionContext ?? '{}',
    );
    expect(durable.circuitDosePolicy).toBe('PRESERVE_AUTHORED_V1');
    expect(result.storedResult.executionAudit).toMatchObject({
      repairAttempted: true,
      providerCalls: 2,
    });
  });
});

describe('A1 incident recovery through the real planning engine, offline', () => {
  function candidates() {
    const f = weeklyProgramFixture('HOME');
    const slot = f.program.slots.session_1;
    if (!slot.cooldown) throw new Error('Missing cooldown fixture');
    const activity = slot.cooldown.activities[0];
    if (activity.kind === 'RESISTANCE')
      throw new Error('Expected native clock');
    const cap = f.blueprint.slots[0].phases.cooldown!;
    const valid = {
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
              { ...activity, seconds: 60 },
            ],
          },
        },
      },
    };
    const invalid = {
      ...valid,
      slots: {
        ...valid.slots,
        session_1: {
          ...valid.slots.session_1,
          cooldown: {
            ...valid.slots.session_1.cooldown,
            activities: [
              { ...activity, seconds: cap - 60 },
              { ...activity, seconds: 120 },
            ],
          },
        },
      },
    };
    const legacy = new WorkoutPlanV2Parser().parse(
      JSON.stringify(
        compileWorkoutWeeklyProgram(
          JSON.stringify(f.program),
          f.context,
          f.strategy,
          f.blueprint,
        ),
      ),
    );
    return { valid, invalid, legacy, cap };
  }

  function nativeProposal(
    base: GeneratedWorkoutPlanV2Candidate,
    execution: 'CONFLICT' | 'REPAIRED',
    changedClock = false,
  ) {
    return {
      ...base,
      sessions: base.sessions.map((session, si) => ({
        ...session,
        blocks: session.blocks.map((block, bi) => ({
          ...block,
          activities: block.activities.map((activity, ai) =>
            si === 0 && bi === 0 && ai === 0 && activity.kind === 'TIMED'
              ? {
                  ...activity,
                  durationSeconds: changedClock
                    ? 240
                    : activity.durationSeconds,
                  prescription: {
                    execution:
                      execution === 'CONFLICT'
                        ? {
                            kind: 'COUNT' as const,
                            minimum: 10,
                            maximum: 10,
                            perSide: false,
                            alternating: false,
                          }
                        : null,
                    load: null,
                    effort: null,
                    enduranceMetrics: [],
                  },
                }
              : activity,
          ),
        })),
      })),
    };
  }

  it('repairs a rejected cooldown into a fully validated V15 result with numeric feedback', async () => {
    const { valid, invalid, cap } = candidates();
    const s = await subject([JSON.stringify(invalid), JSON.stringify(valid)]);
    const result = await s.engine.generateCandidate(s.input);
    expect(result.status).toBe('PENDING_COMPLETION');
    expect(result.output.validation.status).not.toBe('INVALID');
    expect(result.output.sessions).toHaveLength(3);
    expect(s.createStandaloneJob).toHaveBeenCalledTimes(1);
    expect(s.failJob).not.toHaveBeenCalled();
    const request = JSON.parse(s.repairs[0]) as {
      repair: {
        instruction: string;
        validationIssues: Array<{
          details?: { observed: number; maximum: number };
        }>;
      };
    };
    expect(request.repair.validationIssues).toContainEqual(
      expect.objectContaining({
        details: expect.objectContaining({ observed: cap + 60, maximum: cap }),
      }),
    );
    expect(request.repair).toMatchObject({
      phaseTimeCorrections: expect.arrayContaining([
        expect.objectContaining({
          removeAtLeastSeconds: 60,
          phaseBudgetSeconds: cap,
        }),
      ]),
    });
    expect(request.repair.instruction).toContain('Time budget:');
    expect(request.repair.instruction).not.toContain(
      'sets 1 per activity and 2-3 rounds',
    );
    expect(result.storedResult.executionAudit).toMatchObject({
      providerCalls: 2,
      repairAttempted: true,
    });
  });

  it.each([false, true])(
    'repairs only the native execution representation (changes other clock: %s)',
    async (changedClock) => {
      const { legacy } = candidates();
      const s = await subject([
        JSON.stringify(nativeProposal(legacy, 'CONFLICT')),
        JSON.stringify(nativeProposal(legacy, 'REPAIRED', changedClock)),
      ]);
      s.activation.isV15Authorized.mockReturnValue(false);
      s.createStandaloneJob.mockResolvedValue({
        ...s.job,
        promptVersion: {
          name: WORKOUT_PLANNING_V2_PROMPT_V12.name,
          version: WORKOUT_PLANNING_V2_PROMPT_V12.version,
          prompt: WORKOUT_PLANNING_V2_PROMPT_V12.instructions,
        },
      });
      if (changedClock) {
        await expect(s.engine.generateCandidate(s.input)).rejects.toMatchObject(
          {
            validation: {
              issues: [
                expect.objectContaining({
                  reason: 'NATIVE_EXECUTION_REPAIR_CHANGED_OTHER_FIELDS',
                }),
              ],
            },
          },
        );
        expect(s.failJob).toHaveBeenCalledTimes(1);
      } else {
        const result = await s.engine.generateCandidate(s.input);
        expect(result.output.validation.status).not.toBe('INVALID');
        expect(result.storedResult.executionAudit).toMatchObject({
          providerCalls: 2,
          repairAttempted: true,
        });
        expect(s.failJob).not.toHaveBeenCalled();
      }
      expect(s.repairs).toHaveLength(1);
      expect(JSON.parse(s.repairs[0]).repair.contract).toBe(
        'NATIVE_EXECUTION_V1',
      );
    },
  );

  it.each([
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ])(
    'resumes fallback only with current provenance=%s, persisted rejection=%s',
    async (currentProvenance, persistedRejection) => {
      const { invalid, legacy } = candidates();
      const s = await subject([JSON.stringify(invalid)]);
      Object.assign(s.activation, { isV12FallbackEnabled: () => true });
      const jobs = new Map<string, typeof s.job>();
      s.findWorkoutOperation.mockImplementation(
        (_userId: string, key: string) =>
          Promise.resolve(jobs.get(key) ?? null),
      );
      s.createStandaloneJob.mockImplementation(
        (args: { operationKey: string; promptName: string }) => {
          const definition =
            args.promptName === WORKOUT_PLANNING_V2_PROMPT_V12.name
              ? WORKOUT_PLANNING_V2_PROMPT_V12
              : WORKOUT_PLANNING_V2_PROMPT;
          const job = {
            ...s.job,
            id: `job-${definition.version}`,
            promptVersion: {
              name: definition.name,
              version: definition.version,
              prompt: definition.instructions,
            },
          };
          jobs.set(args.operationKey, job);
          return Promise.resolve(job);
        },
      );
      let paused = false;
      s.runTextJob.mockImplementation(
        (jobId: string, options: Parameters<AIService['runTextJob']>[1]) => {
          const response = {
            outputText:
              jobId === 'job-12'
                ? JSON.stringify(legacy)
                : JSON.stringify(invalid),
            responseId: `offline-${jobId}`,
            model: 'offline-only',
            promptTokens: 10,
            completionTokens: 20,
            totalTokens: 30,
          };
          if (!paused) {
            paused = true;
            const execution = JSON.parse(
              options.executionContext ?? '{}',
            ) as Record<string, unknown>;
            expect(execution.fallbackOrigin).toMatchObject({
              revision: 'V15_FALLBACK_V1',
              userId: s.input.userId,
            });
            if (!currentProvenance) delete execution.fallbackOrigin;
            const job = [...jobs.values()].find((value) => value.id === jobId);
            if (!job) throw new Error('Missing durable job');
            Object.assign(job, {
              status: AIJobStatus.PROCESSING,
              leaseExpiresAt: new Date(0),
              result: {
                durableTextOperation: {
                  revision: DURABLE_TEXT_REVISION,
                  requestInput: options.input,
                  executionContext: JSON.stringify(execution),
                  deadlineAt: new Date(Date.now() + 600_000).toISOString(),
                  attempts: [],
                  initialValidated: false,
                  repairInput: null,
                  accountingIssue: null,
                },
              },
            });
            return Promise.reject(new DurableTextPendingError());
          }
          const repair = options.repairInput?.(response);
          return Promise.resolve({
            ...response,
            providerCalls: repair ? 2 : 1,
            providerAttempts: repair ? [response, response] : [response],
          });
        },
      );
      await expect(s.engine.generateCandidate(s.input)).rejects.toBeInstanceOf(
        DurableTextPendingError,
      );
      if (persistedRejection) {
        const job = [...jobs.values()][0];
        Object.assign(job, {
          status: AIJobStatus.FAILED,
          result: {
            ...(job.result ?? {}),
            rejection: {
              stage: 'POST_GENERATION_VALIDATION',
              issues: [
                {
                  code: 'INVALID_PARAMETER',
                  severity: 'ERROR',
                  path: 'session_1.cooldown',
                },
              ],
            },
          },
        });
      }
      if (currentProvenance) {
        const result = await s.engine.generateCandidate(s.input);
        expect(result.output.validation.status).not.toBe('INVALID');
        expect(result.output.generationMetadata.aiJobId).toBe('job-12');
        expect(
          s.createStandaloneJob.mock.calls.map(([args]) => args.promptName),
        ).toEqual([
          WORKOUT_PLANNING_V2_PROMPT.name,
          WORKOUT_PLANNING_V2_PROMPT_V12.name,
        ]);
      } else {
        await expect(s.engine.generateCandidate(s.input)).rejects.toThrow();
        expect(s.createStandaloneJob).toHaveBeenCalledTimes(1);
      }
    },
  );
});
