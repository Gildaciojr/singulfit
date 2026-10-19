import { AIJobStatus, FitnessGoal } from '@prisma/client';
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
  WORKOUT_PLANNING_V2_PROMPT,
  WORKOUT_PLANNING_V2_PROMPT_V12,
} from './workout-planning-v2.prompt.definition';
import { WorkoutWeeklyFactsRequiredError } from './workout-weekly-program.contract';
import { WorkoutApplicationExecutorService } from './execution/workout-application-executor.service';
import type { WorkoutPlanV2PersistenceService } from './persistence/workout-plan-v2-persistence.service';

const MESSAGES = [
  'Quero que você gere um novo plano de treino personalizado para mim, utilizando meu perfil e todas as informações que já te passei.',
  'Gere um treino para mim',
];

async function sarayLike(
  message: string,
  requestId: string,
  overrides: {
    experience?: string;
    weeklyFrequency?: number;
    authorized?: boolean;
    noDays?: boolean;
  } = {},
) {
  const base = routingSnapshot();
  const snapshot = {
    ...base,
    training: {
      ...base.training,
      primaryGoal: knownDatum(FitnessGoal.WEIGHT_LOSS),
      preferredModality: knownDatum('HOME_WORKOUT'),
      environment: knownDatum('HOME'),
      experienceLevel: overrides.experience
        ? knownDatum(overrides.experience)
        : unknownDatum<string>(),
      weeklyFrequency:
        overrides.weeklyFrequency === undefined
          ? unknownDatum<number>()
          : knownDatum(overrides.weeklyFrequency),
      sessionDurationMinutes: unknownDatum<number>(),
      availableEquipment: unknownDatum<readonly string[]>(),
    },
    routine: {
      ...base.routine,
      availableTrainingDays: overrides.noDays
        ? unknownDatum<readonly string[]>()
        : knownDatum(['MONDAY', 'WEDNESDAY', 'FRIDAY']),
    },
    restrictions: { ...base.restrictions, physicalLimitations: knownDatum([]) },
  };
  const input = (
    await new GenerateWorkoutPlanV2InputBuilder({} as never, {} as never).build(
      {
        userId: 'saray-like',
        profileId: 'saray-like-profile',
        snapshot,
        currentMessage: message,
        requestId,
        referenceDate: new Date('2026-10-19T19:12:33Z'),
      } as never,
    )
  ).generationInput;
  const createStandaloneJob = jest.fn().mockResolvedValue({
    id: 'job',
    promptVersionId: 'p',
    promptVersion: {
      name: String(WORKOUT_PLANNING_V2_PROMPT.name),
      version: Number(WORKOUT_PLANNING_V2_PROMPT.version),
      prompt: WORKOUT_PLANNING_V2_PROMPT.instructions,
    },
    status: AIJobStatus.PENDING,
    result: null,
    leaseExpiresAt: null,
  });
  const runTextJob = jest
    .fn()
    .mockRejectedValue(new Error('PROVIDER_NOT_CALLED_IN_TEST'));
  const ai = {
    findWorkoutOperation: jest.fn().mockResolvedValue(null),
    createStandaloneJob,
    runTextJob,
    failJob: jest.fn(),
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
      isV15Authorized: () => overrides.authorized !== false,
    } as unknown as WorkoutPromptActivationService,
  );
  return {
    engine,
    input,
    createStandaloneJob,
    runTextJob,
  };
}

function payloadOf(runTextJob: jest.Mock): string {
  return String(
    (runTextJob.mock.calls[0]?.[1] as { input?: string } | undefined)?.input ??
      '',
  );
}

describe('P0 Saray 19/10: V15 weekly facts before AIJob', () => {
  it.each(MESSAGES)(
    'admits a V15 AIJob with inferred frequency and safe duration: %s',
    async (message) => {
      const s = await sarayLike(message, `new-request:${message.length}`);
      await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
        'PROVIDER_NOT_CALLED_IN_TEST',
      );
      expect(s.createStandaloneJob).toHaveBeenCalledTimes(1);
      expect(s.createStandaloneJob.mock.calls[0][0]).toMatchObject({
        promptName: WORKOUT_PLANNING_V2_PROMPT.name,
        usageEntitlementCode: 'WORKOUT_PLAN_GENERATION',
      });
      const prepared = s.engine.prepare(s.input);
      expect(prepared.readiness?.status).toBe('READY');
    },
  );

  it('plans one slot per confirmed available day, capped by the 20 min safe proposal', async () => {
    const s = await sarayLike(MESSAGES[1], 'slots');
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
      'PROVIDER_NOT_CALLED_IN_TEST',
    );
    const payload = payloadOf(s.runTextJob);
    expect(payload).toContain('weeklyBlueprint');
    expect(payload.match(/"maximumSeconds":1200/g)?.length).toBe(3);
  });

  it('never overrides a confirmed weekly frequency with the available-day count', async () => {
    const s = await sarayLike(MESSAGES[1], 'freq', { weeklyFrequency: 2 });
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
      'PROVIDER_NOT_CALLED_IN_TEST',
    );
    expect(payloadOf(s.runTextJob).match(/"maximumSeconds":/g)?.length).toBe(2);
  });

  it('still requires a declared duration for a confirmed intermediate athlete, before any AIJob', async () => {
    const s = await sarayLike(MESSAGES[1], 'inter', {
      experience: 'INTERMEDIATE',
    });
    const error: unknown = await s.engine
      .generateCandidate(s.input)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkoutWeeklyFactsRequiredError);
    expect(error).toMatchObject({
      message: 'WORKOUT_WEEKLY_AUTHORIZED_FACTS_REQUIRED',
      missingFields: ['SESSION_DURATION'],
    });
    expect(s.createStandaloneJob).not.toHaveBeenCalled();
  });

  it('turns missing weekly facts into a clarification, never a generic failure', async () => {
    const s = await sarayLike(MESSAGES[1], 'clarify', {
      experience: 'INTERMEDIATE',
    });
    const executor = new WorkoutApplicationExecutorService(s.engine, {
      persist: jest.fn(),
    } as unknown as WorkoutPlanV2PersistenceService);
    const result = await executor.execute({
      generationInput: s.input,
      ownership: { userId: 'saray-like', profileId: 'saray-like-profile' },
    });
    expect(result).toMatchObject({
      kind: 'CLARIFICATION',
      missingFields: ['SESSION_DURATION'],
      aiJobCompleted: false,
    });
    expect(s.createStandaloneJob).not.toHaveBeenCalled();
  });

  it('keeps unauthorized users on V12 without V15 weekly inference', async () => {
    const s = await sarayLike(MESSAGES[1], 'v12', { authorized: false });
    await s.engine.generateCandidate(s.input).catch(() => undefined);
    expect(s.createStandaloneJob.mock.calls[0]?.[0]).toMatchObject({
      promptName: WORKOUT_PLANNING_V2_PROMPT_V12.name,
    });
    expect(payloadOf(s.runTextJob)).not.toContain('weeklyBlueprint');
  });
  it('proposes a conservative 3x week when neither days nor frequency exist', async () => {
    const s = await sarayLike(MESSAGES[1], 'no-days', { noDays: true });
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow(
      'PROVIDER_NOT_CALLED_IN_TEST',
    );
    expect(payloadOf(s.runTextJob).match(/"maximumSeconds":/g)?.length).toBe(3);
    expect(payloadOf(s.runTextJob)).toContain('CONSERVATIVE_DEFAULT');
  });
});
