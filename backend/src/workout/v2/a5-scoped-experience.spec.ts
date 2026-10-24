import type { CoachProfileSnapshotBuilder } from '../../context/coach-profile-snapshot.builder';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AIService } from '../../ai/ai.service';
import {
  knownDatum,
  routingSnapshot,
} from '../../conversation/tests/conversation-routing.fixtures';
import { GenerateWorkoutPlanV2InputBuilder } from './generate-workout-plan-v2-input.builder';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import { WorkoutPlanningReadinessService } from './workout-planning-readiness.service';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { WorkoutPlanningEngineV2Service } from './workout-planning-engine-v2.service';
import { WorkoutArtifactResolverService } from './workout-artifact-resolver.service';
import { WorkoutPlanningSafetyService } from './workout-planning-safety.service';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import type { WorkoutPromptActivationService } from './workout-prompt-activation.service';
import type { WorkoutExperienceLevel } from './workout-planning-context.contract';
import {
  currentWorkoutModality,
  legacyWorkoutModality,
} from './workout-modality-resolution.service';

describe('A5 current experience evidence belongs to its speaker and modality', () => {
  const builder = new GenerateWorkoutPlanV2InputBuilder(
    {} as CoachProfileSnapshotBuilder,
    {} as PrismaService,
  );
  const referenceDate = new Date('2026-10-24T12:00:00Z');
  async function evaluate(message: string, savedModality = 'GYM_STRENGTH') {
    const base = routingSnapshot();
    const snapshot = {
      ...base,
      training: {
        ...base.training,
        preferredModality: knownDatum(savedModality),
        experienceLevel: knownDatum('ADVANCED'),
      },
    };
    const { generationInput } = await builder.build({
      userId: 'a5-user',
      profileId: 'a5-profile',
      requestId: 'a5-request',
      snapshot,
      referenceDate,
      currentMessage: message,
    });
    const recognized = generationInput.recognizedContext;
    expect(recognized.modality).toEqual({
      status: 'CONFIRMED',
      value: 'CROSSFIT',
    });
    const context = new WorkoutPlanningContextBuilder().build({
      snapshot,
      artifactType: 'WEEKLY_PLAN',
      modality: 'CROSSFIT',
      recognizedContext: recognized,
      referenceDate,
    });
    return {
      input: generationInput,
      recognized,
      legacy: generationInput.legacyV9RecognizedContext,
      context,
      strategy: new WorkoutPlanningStrategyService().build(context, 15),
      readiness: new WorkoutPlanningReadinessService().evaluate(
        snapshot,
        'WEEKLY_PLAN',
        'CROSSFIT',
        recognized,
        false,
      ),
    };
  }

  it.each([
    'sou avançado na academia, quero CrossFit',
    'quero CrossFit, sou avançado na academia',
    'sou avançado na musculação e quero CrossFit',
    'na academia sou avançado; quero CrossFit',
    'sou intermediário em corrida, quero CrossFit',
    'quero CrossFit, sou iniciante e avançado na academia',
  ])(
    'asks about CrossFit rather than transferring another activity: %s',
    async (message) => {
      const result = await evaluate(message);
      expect(result.recognized.experience).toBeUndefined();
      expect(result.recognized.factSources?.experience).toBeUndefined();
      expect(result.context.training.experience).toEqual({ status: 'NOT_SET' });
      expect(result.strategy.technicalMovementsAllowed).toBe(false);
      expect(result.readiness.missingFields).toContain('EXPERIENCE');
      expect(result.readiness.status).toBe('BLOCKED');
    },
  );

  it.each([
    'minha esposa é avançada, quero CrossFit',
    'quero CrossFit e minha esposa é avançada',
    'eu quero CrossFit com minha esposa que é avançada',
    'ela é avançada no CrossFit, quero CrossFit',
    'ela treina comigo e é avançada, quero CrossFit',
    'minha esposa diz que sou avançado, quero CrossFit',
  ])(
    'does not turn another person into CURRENT_EXPLICIT: %s',
    async (message) => {
      const result = await evaluate(message);
      expect(result.recognized.experience).toBeUndefined();
      expect(result.context.training.experience.status).toBe('NOT_SET');
      expect(result.strategy.technicalMovementsAllowed).toBe(false);
      expect(result.readiness.missingFields).toContain('EXPERIENCE');
    },
  );

  it.each<readonly [string, WorkoutExperienceLevel]>([
    ['sou iniciante no CrossFit', 'BEGINNER'],
    ['quero CrossFit, sou intermediário', 'INTERMEDIATE'],
    ['sou avançada no CrossFit', 'ADVANCED'],
    ['quero CrossFit, nunca treinei', 'BEGINNER'],
    ['sou avançado na academia e iniciante no CrossFit', 'BEGINNER'],
    ['no CrossFit sou intermediária; na academia sou avançada', 'INTERMEDIATE'],
    ['minha esposa é avançada e eu sou iniciante no CrossFit', 'BEGINNER'],
    ['minha esposa é avançada e sou iniciante no CrossFit', 'BEGINNER'],
    ['quero CrossFit, sou avançado, na verdade sou iniciante', 'BEGINNER'],
  ])(
    'accepts only the explicit current level in %s',
    async (message, level) => {
      const result = await evaluate(message);
      expect(result.recognized.experience).toEqual({
        status: 'CONFIRMED',
        value: level,
      });
      expect(result.recognized.factSources?.experience).toBe(
        'CURRENT_EXPLICIT',
      );
      expect(result.context.training.experience).toEqual({
        status: 'CONFIRMED',
        value: level,
      });
      expect(result.readiness.missingFields).not.toContain('EXPERIENCE');
      expect(result.readiness.confirmationRequiredFields).not.toContain(
        'EXPERIENCE',
      );
      expect(result.strategy.technicalMovementsAllowed).toBe(
        level !== 'BEGINNER',
      );
    },
  );

  it.each([
    'quero CrossFit, não sou avançado',
    'quero CrossFit, avançado não',
    'quero CrossFit, nunca fui avançado',
    'quero CrossFit, sou iniciante e avançado',
    'quero CrossFit, sou intermediário ou avançado',
    'quero CrossFit, sou avançado, não sou avançado',
    'sou avançado, na academia, quero CrossFit',
  ])(
    'clarifies denied/conflicting levels even with saved CrossFit expertise: %s',
    async (message) => {
      const result = await evaluate(message, 'CROSSFIT');
      expect(result.recognized.experience?.status).toBe(
        'REQUIRES_CONFIRMATION',
      );
      expect(result.context.training.experience.status).toBe(
        'REQUIRES_CONFIRMATION',
      );
      expect(result.strategy.technicalMovementsAllowed).toBe(false);
      expect(result.readiness.confirmationRequiredFields).toContain(
        'EXPERIENCE',
      );
      expect(result.readiness.status).toBe('REQUIRES_CONFIRMATION');
    },
  );

  it('keeps a clear self correction while a denied different level adds no capability', async () => {
    const result = await evaluate(
      'quero CrossFit, não sou avançado, sou iniciante',
    );
    expect(result.context.training.experience).toEqual({
      status: 'CONFIRMED',
      value: 'BEGINNER',
    });
    expect(result.strategy.technicalMovementsAllowed).toBe(false);
  });

  it('retains the historical V9 interpretation separately from new scoped evidence', async () => {
    const result = await evaluate('sou avançado na academia, quero CrossFit');
    expect(result.recognized.experience).toBeUndefined();
    expect(result.legacy?.experience).toEqual({
      status: 'CONFIRMED',
      value: 'ADVANCED',
    });
    expect(result.legacy?.experienceScopePolicy).toBeUndefined();
  });

  it.each([
    ['sou avançado na musculação e quero CrossFit', 'GYM_STRENGTH'],
    ['sou intermediário em corrida, quero CrossFit', 'RUNNING'],
  ] as const)(
    'preserves V9 first-mention replay while resolving the current request: %s',
    async (message, historical) => {
      const result = await evaluate(message);
      expect(legacyWorkoutModality(message).modality).toBe(historical);
      expect(result.legacy?.modality).toEqual({
        status: 'CONFIRMED',
        value: historical,
      });
      expect(result.recognized.modality).toEqual({
        status: 'CONFIRMED',
        value: 'CROSSFIT',
      });
    },
  );

  it.each([
    ['sou avançado na academia, quero CrossFit', 'CROSSFIT'],
    ['sou avançado na musculação e quero CrossFit', 'CROSSFIT'],
    ['sou intermediário em corrida, quero CrossFit', 'CROSSFIT'],
    ['faço corrida, monte um treino de CrossFit', 'CROSSFIT'],
    ['sou avançado no CrossFit, quero musculação', 'GYM_STRENGTH'],
    ['sou avançado em corrida, quero treinar em casa', 'HOME_WORKOUT'],
    ['quero musculação para melhorar meu CrossFit', 'GYM_STRENGTH'],
    ['para melhorar meu CrossFit, quero musculação', 'GYM_STRENGTH'],
    ['quero CrossFit, agora quero caminhada', 'WALKING'],
    ['quero CrossFit, agora não quero corrida', 'CROSSFIT'],
    ['minha esposa quer corrida, eu quero CrossFit', 'CROSSFIT'],
  ] as const)(
    'resolves the affirmative request without confusing historical skill/purpose: %s',
    (message, modality) => {
      expect(currentWorkoutModality(message).modality).toBe(modality);
    },
  );

  it('keeps alternatives ambiguous and refuses to turn another person into the customer request', () => {
    expect(
      currentWorkoutModality(
        'sou avançado na academia, quero CrossFit ou corrida',
      ),
    ).toMatchObject({ modality: null, action: 'AMBIGUOUS' });
    expect(currentWorkoutModality('minha esposa quer CrossFit')).toMatchObject({
      modality: null,
      action: 'OTHER',
    });
    expect(currentWorkoutModality('treino de corrida geral').action).toBe(
      'OTHER',
    );
  });

  it.each(['gere um treino de CrossFit', 'faça um treino de CrossFit'])(
    'recognizes the requested effect without changing the historical reader: %s',
    (message) => {
      expect(currentWorkoutModality(message)).toMatchObject({
        modality: 'CROSSFIT',
        action: 'PLAN_REQUEST',
      });
      expect(legacyWorkoutModality(message).action).toBe('OTHER');
    },
  );

  it.each([
    ['', 'BLOCKED', 'NOT_SET'],
    [', sou iniciante no CrossFit', 'READY', 'CONFIRMED'],
  ] as const)(
    'does not reject current V15 preflight because an unused historical projection was ambiguous: %s',
    async (suffix, readiness, experience) => {
      const message = `sou avançado em musculação ou corrida, quero CrossFit${suffix}`;
      expect(legacyWorkoutModality(message).action).toBe('AMBIGUOUS');
      expect(currentWorkoutModality(message)).toMatchObject({
        modality: 'CROSSFIT',
        action: 'PLAN_REQUEST',
      });
      const result = await evaluate(message);
      const engine = new WorkoutPlanningEngineV2Service(
        new WorkoutArtifactResolverService(),
        new WorkoutPlanningReadinessService(),
        new WorkoutPlanningContextBuilder(),
        new WorkoutPlanningStrategyService(),
        new WorkoutPlanningSafetyService(),
        new WorkoutPlanV2Validator(),
        {} as AIService,
        undefined,
        {
          isV15Authorized: () => true,
        } as unknown as WorkoutPromptActivationService,
      );
      const prepared = engine.prepare(result.input);
      expect(prepared.resolution.modality).toBe('CROSSFIT');
      expect(prepared.readiness?.status).toBe(readiness);
      expect(prepared.context?.training.experience.status).toBe(experience);
      expect(prepared.strategy?.technicalMovementsAllowed).toBe(false);
      expect(result.input.legacyV9RecognizedContext).toBeUndefined();
    },
  );

  it('keeps explicit legacy ambiguity and requests without a new owned identity rejected', async () => {
    const message = 'sou avançado em musculação ou corrida, quero CrossFit';
    await expect(
      builder.resolveDeclaredContext(message, undefined, true),
    ).rejects.toThrow('Qual modalidade de treino você prefere?');
    await expect(
      builder.build({
        userId: 'a5-user',
        profileId: 'a5-profile',
        snapshot: routingSnapshot(),
        referenceDate,
        currentMessage: message,
      }),
    ).rejects.toThrow('Qual modalidade de treino você prefere?');
    await expect(
      builder.build({
        userId: 'a5-user',
        profileId: 'a5-profile',
        snapshot: routingSnapshot(),
        referenceDate,
        requestId: 'a5-current-ambiguous',
        currentMessage: 'quero CrossFit ou corrida',
      }),
    ).rejects.toThrow('Qual modalidade de treino você prefere?');
  });
});
