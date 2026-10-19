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
  WORKOUT_PLANNING_V2_PROMPT_V14 as WORKOUT_PLANNING_V2_PROMPT,
  WORKOUT_PLANNING_V2_PROMPT_V13,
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
      ...WORKOUT_PLANNING_V2_PROMPT,
      prompt: WORKOUT_PLANNING_V2_PROMPT.instructions,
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
  const historicalKey = `workout-planning-v2:${createHash('sha256').update(`${input.userId}:14:ai-first-v10-weekday-v1:request:${input.currentRequest?.requestId}`).digest('hex')}`;
  const historicalJobs = new Map<string, unknown>([[historicalKey, job]]);
  const findWorkoutOperation = jest.fn((_userId: string, key: string) =>
    Promise.resolve(historicalJobs.get(key) ?? null),
  );
  const createStandaloneJob = jest.fn().mockResolvedValue(job);
  const runTextJob = jest.fn(
    (_id: string, options: Parameters<AIService['runTextJob']>[1]) => {
      const initial = response(outputs[0]);
      const repair = options?.repairInput?.(initial);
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
  } as unknown as AIService;
  const engine = new WorkoutPlanningEngineV2Service(
    new WorkoutArtifactResolverService(),
    new WorkoutPlanningReadinessService(),
    new WorkoutPlanningContextBuilder(),
    new WorkoutPlanningStrategyService(),
    new WorkoutPlanningSafetyService(),
    new WorkoutPlanV2Validator(),
    ai,
    undefined,
    {
      ensureActive: jest.fn().mockResolvedValue(undefined),
    } as unknown as WorkoutPromptActivationService,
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
    historicalJobs,
    historicalKey,
    creates: () => creates,
  };
}
describe('V14 real engine admission, bounded repair and historical routing, offline', () => {
  it.each(V14_SCENARIOS)(
    'executes %s through the actual input builder, readiness and context without extra profile questions',
    async (scenario) => {
      const draft = v14Fixture(scenario).draft;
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
        draft.modality,
      );
      const result = await s.engine.generateCandidate(s.input);
      expect(result.output.sessions.map((session) => session.weekday)).toEqual(
        draft.sessions.map((session) => session.weekday),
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
    const draft = v14Fixture('HOME').draft;
    const s = await subject([JSON.stringify(draft)]);
    const result = await s.engine.generateCandidate(s.input);
    expect(result.output.sessions).toHaveLength(3);
    expect(result.storedResult.generationContract).toBe('PLAN_DRAFT_V14');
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
      'workout_plan_draft_v14',
    );
    expect(s.failJob).not.toHaveBeenCalled();
  });
  it('permits one parser/structural repair and revalidates the complete replacement', async () => {
    const s = await subject(['{', JSON.stringify(v14Fixture('HOME').draft)]);
    const result = await s.engine.generateCandidate(s.input);
    expect(result.storedResult.executionAudit).toMatchObject({
      providerCalls: 2,
      repairAttempted: true,
    });
    expect(s.creates()).toBe(2);
  });
  it('replays a completed V14 from its compiled V2 document without another provider call', async () => {
    const s = await subject([JSON.stringify(v14Fixture('HOME').draft)]);
    const initial = await s.engine.generateCandidate(s.input);
    s.historicalJobs.set(s.historicalKey, {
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
    const d = {
      ...v14Fixture('HOME').draft,
      title: 'Exercícios usando cadeira',
    };
    const s = await subject([
      JSON.stringify(d),
      JSON.stringify(v14Fixture('HOME').draft),
    ]);
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow();
    expect(s.creates()).toBe(1);
    expect(s.failJob).toHaveBeenCalledTimes(1);
  });
  it('finds an original V13 terminal operation and never reopens it as V14', async () => {
    const s = await subject([JSON.stringify(v14Fixture('HOME').draft)]);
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
});
