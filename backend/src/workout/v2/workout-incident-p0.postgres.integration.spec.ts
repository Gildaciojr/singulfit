import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ActivationOnboardingService } from '../../activation/activation-onboarding.service';
import { EventBusService } from '../../event-bus/event-bus.service';
import { AuditService } from '../../observability/audit.service';
import { AIService } from '../../ai/ai.service';
import { DURABLE_TEXT_REVISION } from '../../ai/durable-text-operation.contract';
import { AIUsageService } from '../../ai/ai-usage.service';
import { UsageService } from '../../usage/usage.service';
import { CoachProfileFieldRegistryService } from '../../context/profile-acquisition/coach-profile-field-registry.service';
import {
  ProfileQuestionSpecificationService,
  ProfileQuestionRealizerService,
} from '../../context/profile-acquisition/profile-question.service';
import { ProfileAnswerRecognizerService } from '../../context/profile-acquisition/profile-answer-recognizer.service';
import {
  CoachProfileMutationCommandFactoryService,
  CoachProfileMutationService,
} from '../../context/profile-acquisition/coach-profile-mutation.service';
import { ProfileAcquisitionOperationalConfigService } from '../../context/profile-acquisition/profile-acquisition-operational-config.service';
import { ProfileAcquisitionAuthorizationService } from '../../context/profile-acquisition/profile-acquisition-authorization.service';
import { ProfileAcquisitionInternalEligibilityService } from '../../context/profile-acquisition/profile-acquisition-internal-eligibility.service';
import { SubscriptionAccessService } from '../../subscriptions/subscription-access.service';
import { CoachProfileSnapshotBuilder } from '../../context/coach-profile-snapshot.builder';
import { CoachProfileAcquisitionProjectionService } from '../../context/profile-acquisition/coach-profile-acquisition-projection.service';
import { ProfileAcquisitionCycleService } from '../../context/profile-acquisition/profile-acquisition-cycle.service';
import { ProfileAcquisitionInternalRolloutService } from '../../context/profile-acquisition/profile-acquisition-internal-rollout.service';
import { ProfileAcquisitionRuntimeService } from '../../context/profile-acquisition/profile-acquisition-runtime.service';
import { CoachAdaptiveProfileCollectorService } from '../../context/coach-adaptive-profile-collector.service';
import { ConversationGoalPlannerService } from '../../context/conversation-goal-planner.service';
import { CurrentNutritionPlanReaderService } from '../../diet/current-nutrition-plan-reader.service';
import { NutritionPlanV2PersistenceValidator } from '../../diet/v2/persistence/nutrition-plan-v2-persistence.validator';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import { buildWorkoutWeeklyBlueprint } from './workout-weekly-program.contract';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import type { GenerateWorkoutPlanV2Input } from './workout-planning-generation.contract';
import { GenerateWorkoutPlanV2InputBuilder } from './generate-workout-plan-v2-input.builder';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { chunkWorkoutWhatsApp } from './workout-whatsapp.chunker';
import { qualityPlan } from './workout-quality.fixtures';
import {
  homeIncidentCandidate,
  homeIncidentContext,
} from './workout-home-incident.fixtures';
import { realReplayPrepared } from './workout-real-replay-p01.fixtures';
import { controlledWorkoutReplayRepair } from './workout-real-replay-p01-repair.fixtures';
import { canonicalizeWorkoutTimedDurations } from './workout-timed-duration.canonicalizer';
import { reconcileWorkoutPrescriptions } from './workout-prescription.policy';
import type { GeneratedWorkoutPlanV2Candidate } from './workout-plan-v2.contract';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type { WorkoutPlanningStrategy } from './workout-planning-strategy.contract';
import { WorkoutPlanV2PersistenceService } from './persistence/workout-plan-v2-persistence.service';
import { WorkoutPlanV2PersistenceValidator } from './persistence/workout-plan-v2-persistence.validator';
import { PrismaWorkoutPlanV2Gateway } from './persistence/prisma-workout-plan-v2.gateway';
import type { PersistWorkoutPlanV2Input } from './persistence/workout-plan-v2-persistence.contract';
import { WORKOUT_PLANNING_V2_PROMPT } from './workout-planning-v2.prompt.definition';
import { WORKOUT_PLAN_GENERATION } from '../../entitlements/entitlement.constants';
import { CoachCommandService } from '../../automation/coach-command.service';
import { AUTOMATION_RULE_CODES } from '../../automation/automation.constants';

import { CoachPlanningExecutionService } from '../../automation/coach-planning-execution.service';
import { CoachPlanningExecutionDispatcherService } from '../../automation/coach-planning-execution-dispatcher.service';
import { LegacyCoachIntentAdapter } from '../../automation/legacy-coach-intent.adapter';
import { PlanningExecutionRoutePolicyService } from '../../automation/planning-execution-route-policy.service';
import { AutomationService } from '../../automation/automation.service';
import { CoachProactiveSchedulePolicy } from '../../automation/coach-proactive-schedule.policy';
import { ACTIVATION_ONBOARDING_PROFILE_SOURCE_KEY } from '../../activation/activation-onboarding.constants';

const dockerUrl = process.env.SINGULFIT_RESUME_LOCAL_DATABASE_URL;
if (
  dockerUrl &&
  !/^postgresql:\/\/postgres:[a-zA-Z0-9_]+@127\.0\.0\.1:55493\/resume_test$/u.test(
    dockerUrl,
  )
)
  throw new Error('Expected the dedicated local resume test database');
const url = dockerUrl ?? process.env.SINGULFIT_P0_INTEGRATION_DATABASE_URL;
if (
  url &&
  !dockerUrl &&
  (process.env.SINGULFIT_P0_ISOLATION !== 'NO_NETWORK_DISPOSABLE' ||
    !/^postgresql:\/\/sf_p0_local:[a-zA-Z0-9_]+@127\.0\.0\.1:5432\/sf_p0_closure\?schema=public$/u.test(
      url,
    ))
)
  throw new Error(
    'P0 workout integration requires the exclusive disposable PostgreSQL endpoint',
  );

(url ? describe : describe.skip)(
  'P0 workout incident — real PostgreSQL, synthetic provider candidate',
  () => {
    const prisma = new PrismaClient({
      datasources: {
        db: {
          url: url ?? 'postgresql://disabled:disabled@127.0.0.1:1/disabled',
        },
      },
    });
    const db = prisma as unknown as PrismaService;
    const bus = new EventBusService(db);
    const onboarding = new ActivationOnboardingService(db, bus);
    const userId = 'workout-p0-local-user';
    const otherUserId = 'workout-p0-local-other';
    const conversationId = 'workout-p0-local-conversation';
    const profileId = 'workout-p0-local-profile';
    const jobId = 'workout-p0-local-job';
    const promptId = 'workout-p0-local-prompt';
    const at = new Date('2026-10-14T12:00:00Z');
    const config = new ConfigService({
      PROFILE_ACQUISITION_MODE: 'PRODUCTIVE',
      OPENAI_TEXT_INPUT_COST_PER_1M_USD: '1',
      OPENAI_TEXT_OUTPUT_COST_PER_1M_USD: '1',
    });
    const registry = new CoachProfileFieldRegistryService();
    const questions = new ProfileQuestionSpecificationService(registry);
    const recognizer = new ProfileAnswerRecognizerService(registry);
    const factory = new CoachProfileMutationCommandFactoryService(registry);
    const operational = new ProfileAcquisitionOperationalConfigService(config);
    const authorization = new ProfileAcquisitionAuthorizationService(
      db,
      operational,
      new ProfileAcquisitionInternalEligibilityService(db),
      new SubscriptionAccessService(db),
    );
    const mutation = new CoachProfileMutationService(
      db,
      registry,
      operational,
      authorization,
    );
    const builder = new CoachProfileSnapshotBuilder(
      db,
      new CoachProfileAcquisitionProjectionService(),
      new CurrentNutritionPlanReaderService(
        db,
        new NutritionPlanV2PersistenceValidator(),
      ),
    );
    const cycles = new ProfileAcquisitionCycleService(
      db,
      operational,
      authorization,
    );
    const acquisition = new ProfileAcquisitionInternalRolloutService(
      db,
      bus,
      operational,
      new ProfileAcquisitionInternalEligibilityService(db),
      new ProfileAcquisitionRuntimeService(
        db,
        builder,
        new CoachAdaptiveProfileCollectorService(),
        new ConversationGoalPlannerService(),
        questions,
      ),
      questions,
      new ProfileQuestionRealizerService(),
      recognizer,
      factory,
      mutation,
      cycles,
      authorization,
    );
    // Only completeJobInTransaction is exercised: these unused dependencies cannot call a provider.
    const ai = new AIService(
      db,
      {} as never,
      {} as never,
      new AIUsageService(db, config),
      {} as never,
      new UsageService(db, {} as never),
      config,
      bus,
    );
    const persistence = new WorkoutPlanV2PersistenceService(
      new PrismaWorkoutPlanV2Gateway(db),
      new WorkoutPlanV2PersistenceValidator(),
      new AuditService(db),
      ai,
    );
    let serial = 0;
    let verifiedDatabase = false;

    beforeAll(async () => {
      const [identity] = await prisma.$queryRaw<
        readonly {
          version: string;
          directory: string;
          database: string;
          role: string;
          address: string;
          port: number;
        }[]
      >`
      SELECT version(), current_setting('data_directory') AS directory, current_database() AS database,
        current_user AS role, inet_server_addr()::text AS address, inet_server_port() AS port`;
      if (dockerUrl) {
        expect(identity).toMatchObject({
          database: 'resume_test',
          role: 'postgres',
          port: 5432,
        });
        expect(identity.version).toContain('PostgreSQL 16.');
        verifiedDatabase = true;
        return;
      }
      expect(identity.version).toContain('PostgreSQL 16.15');
      expect(identity.directory.replace(/\\/gu, '/')).toMatch(
        /\/singulfit-workout-p0-pg16-20261014\/pgdata$/u,
      );
      expect(identity).toMatchObject({
        database: 'sf_p0_closure',
        role: 'sf_p0_local',
        address: '127.0.0.1/32',
        port: 5432,
      });
      verifiedDatabase = true;
    });
    async function cleanupFixtures() {
      if (!verifiedDatabase) return;
      await prisma.outboxEvent.deleteMany({
        where: {
          OR: [
            { aggregateId: { startsWith: 'workout-p0-local' } },
            { payload: { path: ['userId'], equals: userId } },
          ],
        },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [userId, otherUserId] } },
      });
    }
    afterEach(cleanupFixtures);
    beforeEach(async () => {
      if (!verifiedDatabase)
        throw new Error('Disposable database identity was not verified');
      jest.restoreAllMocks();
      await cleanupFixtures();
      await prisma.user.createMany({
        data: [
          { id: userId, phone: '+12025550141' },
          { id: otherUserId, phone: '+12025550142' },
        ],
      });
      const plan = await prisma.plan.upsert({
        where: {
          type_contractVersion: {
            type: 'BASIC',
            contractVersion: 'workout-p0-local',
          },
        },
        update: {},
        create: {
          type: 'BASIC',
          contractVersion: 'workout-p0-local',
          name: 'Local synthetic plan',
          price: 0,
          imageLimit: 0,
        },
      });
      await prisma.subscription.create({
        data: {
          userId,
          planId: plan.id,
          amount: 0,
          status: 'ACTIVE',
          currentPeriodEnd: new Date('2099-01-01'),
        },
      });
      await prisma.conversation.create({
        data: { id: conversationId, userId, phoneNumber: '+12025550141' },
      });
      await prisma.promptVersion.upsert({
        where: { id: promptId },
        update: {},
        create: {
          id: promptId,
          name: WORKOUT_PLANNING_V2_PROMPT.name,
          version: WORKOUT_PLANNING_V2_PROMPT.version,
          prompt: WORKOUT_PLANNING_V2_PROMPT.instructions,
          isActive: true,
        },
      });
      await prisma.automationRule.upsert({
        where: { code: AUTOMATION_RULE_CODES.DAILY_COACH },
        update: {},
        create: {
          code: AUTOMATION_RULE_CODES.DAILY_COACH,
          name: 'Local synthetic response rule',
        },
      });
    });
    afterAll(() => prisma.$disconnect());

    async function completeOnboarding() {
      await onboarding.start({
        userId,
        activationId: 'workout-p0-local-activation',
        startedAt: at,
      });
      for (const [index, text] of [
        '32',
        '165',
        '80',
        'feminino',
        'emagrecimento',
        'moderado',
        'Não',
        'perder 5 kg',
      ].entries()) {
        const message = await prisma.message.create({
          data: {
            id: `workout-p0-local-message-${++serial}`,
            conversationId,
            direction: 'INBOUND',
            type: 'TEXT',
            content: text,
            timestamp: new Date(at.getTime() + index * 1000),
          },
        });
        await onboarding.processTextMessage({ userId, messageId: message.id });
        // Controlled local transport ACK, no Evolution or WhatsApp call.
        await prisma.outboundMessage.updateMany({
          where: { userId, sourceMessageId: message.id },
          data: {
            status: 'SENT',
            sentAt: message.timestamp,
            externalMessageId: `local-ack-${message.id}`,
          },
        });
      }
    }
    async function setField(
      field: Parameters<ProfileQuestionSpecificationService['forField']>[0],
      text: string,
      source = 'synthetic-profile',
    ) {
      const answer = recognizer.recognize(
        questions.forField(field, 'MISSING_CONTEXTUAL_FIELD'),
        text,
      );
      const command = factory.create({
        userId,
        answer,
        source: 'USER_REPORTED',
        referenceDate: at.toISOString(),
        sourceOperationKey: `workout-p0-local-${source}-${field}`,
        reason: 'INITIAL_ANSWER',
      });
      if (!command) throw new Error('Synthetic profile answer not recognized');
      return mutation.execute(command);
    }
    async function pendingPlan(
      replay?: {
        candidate: GeneratedWorkoutPlanV2Candidate;
        context: WorkoutPlanningContext;
        strategy: WorkoutPlanningStrategy;
      },
      profileAlreadyReady = false,
    ): Promise<PersistWorkoutPlanV2Input> {
      if (!profileAlreadyReady) await completeOnboarding();
      const profile = await prisma.fitnessProfile.findUniqueOrThrow({
        where: { userId },
      });
      const context = replay?.context ?? homeIncidentContext();
      const strategy =
        replay?.strategy ?? new WorkoutPlanningStrategyService().build(context);
      const raw = replay?.candidate ?? homeIncidentCandidate();
      const candidate = new WorkoutPlanV2Parser().parse(JSON.stringify(raw));
      const validation = new WorkoutPlanV2Validator().validate(
        candidate,
        context,
        strategy,
        true,
        true,
        true,
      );
      expect(validation.status).not.toBe('INVALID');
      const output = {
        ...qualityPlan(),
        ...candidate,
        strategy,
        validation,
        generationMetadata: {
          engineVersion: 2 as const,
          aiJobId: jobId,
          promptVersionId: promptId,
          operationKey: 'workout-p0-local-operation',
          model: 'synthetic-model',
          generatedAt: at.toISOString(),
          reused: false,
        },
      };
      await prisma.aIJob.create({
        data: {
          id: jobId,
          userId,
          type: 'WORKOUT',
          status: 'PROCESSING',
          promptVersionId: promptId,
          operationKey: output.generationMetadata.operationKey,
          attempts: 1,
          startedAt: at,
        },
      });
      await prisma.entitlementDefinition.upsert({
        where: { code: WORKOUT_PLAN_GENERATION },
        update: {},
        create: {
          code: WORKOUT_PLAN_GENERATION,
          name: 'Local fixture entitlement',
        },
      });
      await prisma.usageBucket.create({
        data: {
          userId,
          entitlementCode: WORKOUT_PLAN_GENERATION,
          reserved: 1,
          periodStart: new Date('2020-01-01'),
          periodEnd: new Date('2099-01-01'),
        },
      });
      await prisma.usageEvent.create({
        data: {
          userId,
          aiJobId: jobId,
          entitlementCode: WORKOUT_PLAN_GENERATION,
          quantity: 1,
        },
      });
      const storedResult = {
        candidateOutput: JSON.stringify(candidate),
        model: 'synthetic-model',
      };
      return {
        ownership: { userId, profileId: profile.id },
        generation: {
          status: 'PENDING_COMPLETION',
          aiJobId: jobId,
          operationKey: output.generationMetadata.operationKey,
          output,
          reused: false,
          storedResult,
          completion: {
            userId,
            aiJobId: jobId,
            jobType: 'WORKOUT',
            result: storedResult,
            response: {
              responseId: 'workout-p0-local-response',
              model: 'synthetic-model',
              outputText: storedResult.candidateOutput,
              promptTokens: 10,
              completionTokens: 20,
              totalTokens: 30,
            },
          },
        },
      };
    }

    it('P0.1 persists the validated controlled repair of the real anonymized candidate atomically and replays once', async () => {
      if (!realReplayPrepared.context || !realReplayPrepared.strategy)
        throw new Error('Frozen replay context missing');
      const candidate = reconcileWorkoutPrescriptions(
        canonicalizeWorkoutTimedDurations(controlledWorkoutReplayRepair()),
      );
      const input = await pendingPlan({
        candidate,
        context: realReplayPrepared.context,
        strategy: realReplayPrepared.strategy,
      });
      await persistence.persist(input);
      await persistence.persist(input);
      expect(await prisma.workoutPlan.count({ where: { userId } })).toBe(1);
      const stored = await prisma.workoutPlan.findFirstOrThrow({
        where: { userId },
        include: { days: { include: { exercises: true } } },
      });
      expect(stored.days).toHaveLength(1);
      expect(stored.days[0].exercises).toHaveLength(
        candidate.sessions[0].blocks.reduce(
          (count, block) => count + block.activities.length,
          0,
        ),
      );
      expect(
        (await prisma.aIJob.findUniqueOrThrow({ where: { id: jobId } })).status,
      ).toBe('COMPLETED');
      expect(await prisma.aIUsage.count({ where: { aiJobId: jobId } })).toBe(1);
      expect(
        await prisma.usageBucket.findFirstOrThrow({ where: { userId } }),
      ).toMatchObject({ used: 1, reserved: 0 });
      expect(
        await prisma.workoutPlan.count({ where: { userId: otherUserId } }),
      ).toBe(0);
      expect(input.generation.output.strategy.sessionCount).toBe(1);
      expect(input.generation.output.strategy.authorizedEquipment).toEqual([
        'BODYWEIGHT',
      ]);
    });

    it('persists combined negative and explicit empty foods, frequency and weekdays with provenance and user isolation', async () => {
      await completeOnboarding();
      expect((await onboarding.get(userId))?.content.currentState).toBe(
        'PROFILE_COMPLETED',
      );
      await setField('WEEKLY_FREQUENCY', '3x');
      await setField('AVAILABLE_TRAINING_DAYS', 'Segunda Quarta Sexta');
      await setField('DECLARED_FOOD_REJECTIONS', 'Não');
      await setField('DECLARED_FOOD_PREFERENCES', 'Nenhum específico');
      const snapshot = await builder.build(userId, new Date());
      expect(snapshot.training.weeklyFrequency).toMatchObject({
        status: 'KNOWN',
        value: 3,
      });
      expect(snapshot.nutrition.declaredFoodPreferences).toMatchObject({
        status: 'KNOWN',
        value: [],
      });
      expect(snapshot.nutrition.declaredFoodRejections).toMatchObject({
        status: 'KNOWN',
        value: [],
      });
      expect(snapshot.nutrition.foodIntolerances).toMatchObject({
        status: 'KNOWN',
        value: [],
      });
      expect(snapshot.restrictions.medicalConditions.status).not.toBe('KNOWN');
      expect(
        await prisma.coachProfileFieldValue.count({
          where: { userId: otherUserId },
        }),
      ).toBe(0);
      expect(
        await prisma.outboundMessage.count({ where: { userId } }),
      ).toBeGreaterThan(0);
    });
    it.each([false, true])(
      'replays the home/negative/yes/3x/weekdays sequence through real cycles (combined=%s)',
      async (combined) => {
        await completeOnboarding();
        let clock = Date.now();
        async function inbound(text: string) {
          clock += 1000;
          return prisma.message.create({
            data: {
              id: `workout-p0-local-acquisition-${++serial}`,
              conversationId,
              direction: 'INBOUND',
              type: 'TEXT',
              content: text,
              timestamp: new Date(clock),
            },
          });
        }
        async function acknowledge(messageId: string) {
          await prisma.outboundMessage.updateMany({
            where: { userId, sourceMessageId: messageId, status: 'PENDING' },
            data: {
              status: 'SENT',
              sentAt: new Date(clock + 100),
              externalMessageId: `local-ack-${messageId}`,
            },
          });
        }
        async function ask(
          field: Parameters<ProfileQuestionSpecificationService['forField']>[0],
        ) {
          const source = await inbound('Monte meu treino em casa');
          const prepared = await cycles.prepare({
            userId,
            specification: questions.forField(
              field,
              'MISSING_CONTEXTUAL_FIELD',
            ),
            logicalTurn: ++serial,
            origin: `WORKOUT_V2_PRODUCTIVE_GENERATION:${source.id}`,
            operationKey: `workout-p0-local-cycle-${serial}`,
            sourceMessageId: source.id,
            referenceDate: source.timestamp.toISOString(),
            expiresAt: new Date(clock + 3600000).toISOString(),
          });
          if (!prepared.cycleId) throw new Error('Cycle was not prepared');
          await cycles.markAsked({
            userId,
            cycleId: prepared.cycleId,
            askedAt: source.timestamp.toISOString(),
          });
          await prisma.outboundMessage.create({
            data: {
              userId,
              conversationId,
              sourceMessageId: source.id,
              responseType: 'PROFILE_ACQUISITION',
              status: 'SENT',
              sentAt: source.timestamp,
              externalMessageId: `local-question-${source.id}`,
              content: 'Synthetic owned profile question',
            },
          });
        }
        async function capture(text: string) {
          const message = await inbound(text);
          const result = await acquisition.captureActiveResponse({
            userId,
            messageId: message.id,
          });
          await acknowledge(message.id);
          return result;
        }
        await ask('TRAINING_MODALITY');
        expect((await capture('Em casa')).persisted).toBe(true);
        await ask('PHYSICAL_LIMITATIONS');
        expect((await capture('Não')).reason).toBe('CONFIRMATION_REQUESTED');
        expect((await capture('Sim')).persisted).toBe(true);
        await ask('AVAILABLE_TRAINING_DAYS');
        const frequency = await capture(
          combined ? '3x Segunda Quarta Sexta' : '3x',
        );
        expect(frequency).toMatchObject({
          persisted: true,
          reason: 'ANSWER_PERSISTED',
        });
        if (!combined) {
          expect(frequency.continuationMessageId).toBeUndefined();
          expect((await capture('Segunda Quarta Sexta')).persisted).toBe(true);
        }
        const snapshot = await builder.build(userId, new Date(clock));
        expect(snapshot.training.preferredModality).toMatchObject({
          status: 'KNOWN',
          value: 'HOME_WORKOUT',
        });
        expect(snapshot.training.weeklyFrequency).toMatchObject({
          status: 'KNOWN',
          value: 3,
        });
        expect(snapshot.routine.availableTrainingDays).toMatchObject({
          status: 'KNOWN',
          value: ['MONDAY', 'WEDNESDAY', 'FRIDAY'],
        });
        expect(snapshot.restrictions.physicalLimitations).toMatchObject({
          status: 'KNOWN',
          value: [],
        });
        expect(
          await prisma.coachProfileAcquisitionCycle.count({
            where: { userId, active: true },
          }),
        ).toBe(0);
        expect(await prisma.workoutPlan.count({ where: { userId } })).toBe(0);
      },
    );
    function workoutCommands(generate: (input: {generationInput: GenerateWorkoutPlanV2Input}) => Promise<unknown>) {
      const dispatcher = new CoachPlanningExecutionDispatcherService(
        {} as never,
        {} as never,
        {} as never,
        undefined,
        undefined,
        { execute: generate } as never,
        new WorkoutPlanV2Formatter(),
      );
      const planning = new CoachPlanningExecutionService(
        dispatcher,
        builder,
        new LegacyCoachIntentAdapter(),
        new CoachAdaptiveProfileCollectorService(),
        new ConversationGoalPlannerService(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new PlanningExecutionRoutePolicyService({} as never),
        undefined,
        db,
        undefined,
        undefined,
        new GenerateWorkoutPlanV2InputBuilder(builder, db),
      );
      return new CoachCommandService(
        db,
        planning,
        bus,
        { execute: jest.fn() } as never,
        undefined,
        undefined,
        undefined,
        acquisition,
      );
    }

    it('delivers dated CrossFit and home sessions for an ordinary paying customer', async () => {
      await completeOnboarding();
      expect(
        await prisma.user.findUniqueOrThrow({
          where: { id: userId },
          select: { role: true, onboardingCompleted: true },
        }),
      ).toEqual({ role: 'USER', onboardingCompleted: true });
      await setField('TRAINING_EXPERIENCE', 'iniciante');
      await setField('SESSION_DURATION_MINUTES', '30 minutos');
      await setField('WEEKLY_FREQUENCY', '2 vezes');
      await prisma.coachProfileFieldValue.create({
        data: {
          userId,
          field: 'PHYSICAL_LIMITATIONS',
          valueType: 'TEXT_LIST',
          textListValue: [],
          status: 'CONFIRMED',
          source: 'USER_REPORTED',
          confirmationState: 'CONFIRMED',
          confirmedAt: at,
          definitionVersion: 1,
          referenceDate: at,
          operationKey: 'dated-confirmed-limitations',
        },
      });
      const source = await prisma.message.create({
        data: {
          conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          content: 'crossfit hoje e amanhã em casa sem equipamento',
          timestamp: new Date('2026-12-23T15:00:00Z'),
        },
      });
      const generate = jest.fn(async ({generationInput}:{generationInput:GenerateWorkoutPlanV2Input}) => {
        const datedSessions = generationInput.recognizedContext?.datedSessions;
        expect(datedSessions?.map(s => [s.modality,s.date,s.equipment])).toEqual([
          ['CROSSFIT','2026-12-23',expect.arrayContaining(['BARBELL','BODYWEIGHT'])],['HOME_WORKOUT','2026-12-24',['BODYWEIGHT']]
        ]);
        const home = weeklyProgramFixture('HOME');
        const box = weeklyProgramFixture('CROSSFIT');
        const days = datedSessions!.map(s=>s.weekday);
        const schedule = {status:'CONFIRMED' as const,value:days};
        const context = {...home.context, datedSessions, modality:{status:'CONFIRMED' as const,value:'GENERAL_FITNESS' as const},
          training:{...home.context.training,sessionDurationMinutes:box.context.training.sessionDurationMinutes,scheduledTrainingDays:schedule,availableTrainingDays:schedule}};
        const strategy = {...home.strategy,sessionDurationMinutes:box.strategy.sessionDurationMinutes,datedSessions,modality:'GENERAL_FITNESS' as const,sessionCount:2,authorizedEquipment:['BODYWEIGHT'] as const};
        const blueprint = buildWorkoutWeeklyBlueprint(context,strategy,source.content);
        const program = {...home.program,weeklyDesign:'VARIED',slots:{session_1:weeklyProgramFixture('CROSSFIT').program.slots.session_1,session_2:{...home.program.slots.session_1, main:{...home.program.slots.session_1.main,budgetSeconds:1320}}}};
        const candidate = compileWorkoutWeeklyProgram(JSON.stringify(program),context,strategy,blueprint);
        const result = await persistence.persist(await pendingPlan({candidate,context,strategy},true));
        return {kind:'GENERATED',document:result.aggregate.document,projection:result.aggregate};
      });
      const commands = workoutCommands(generate);
      const result = await commands.processTextMessage({
        userId,
        messageId: source.id,
      });
      await commands.processTextMessage({ userId, messageId: source.id });
      const replies = await prisma.coachMessage.findMany({
        where: { userId, context: { path: ['messageId'], equals: source.id } },
        select: { content: true },
      });
      const prompts = await prisma.outboundMessage.count({
        where: {
          userId,
          sourceMessageId: source.id,
          responseType: 'PROFILE_ACQUISITION',
        },
      });
      const plans = await prisma.workoutPlan.count({ where: { userId } });
      const scheduled = await prisma.scheduledMessage.findMany({
        where: {
          userId,
          context: { path: ['sourceMessageId'], equals: source.id },
        },
        orderBy: { scheduledFor: 'asc' },
      });
      const wire = jest.fn(
        async (_message: { number: string; text: string }) => ({
          externalMessageId: 'local-receiver-' + ++serial,
        }),
      );
      const sender = new AutomationService(
        db,
        {} as never,
        {} as never,
        { sendText: wire } as never,
        new SubscriptionAccessService(db),
        bus,
        {} as never,
        {} as never,
        new CoachProactiveSchedulePolicy(),
      );
      for (let retry = 0; retry < 2; retry++) {
        for (const part of scheduled)
          await sender.sendScheduledMessage(
            part.id,
            new Date(Math.max(Date.now(), part.scheduledFor.getTime()) + 1000),
          );
      }
      expect({
        intent: result.intent,
        prompts,
        generations: generate.mock.calls.length,
        plans,
        replies: replies.map((r) => r.content),
        wire: wire.mock.calls.map(([m]) => m.text),
      }).toEqual({
        intent: 'WORKOUT',
        prompts: 0,
        generations: 1,
        plans: 1,
        replies: expect.any(Array),
        wire: expect.arrayContaining([
          expect.stringContaining('CrossFit'),
          expect.stringContaining('Treino em casa'),
        ]),
      });
      const generated = await generate.mock.results[0].value;
      const weekdays = generated.document.sessions.map(session =>
        generated.projection.days.find(day => day.dayNumber === session.sequence)?.weekday ?? null);
      expect(weekdays).toEqual(['WEDNESDAY', 'THURSDAY']);
      const expected = new WorkoutPlanV2Formatter().format(generated.document, {weekdays}).join('\n\n').trimEnd();
      expect(expected).toContain('23/12/2026');
      expect(expected).toContain('24/12/2026');
      const sent = wire.mock.calls.map(([message]) => message.text.split('\n\nRef. ')[0]);
      expect(sent.filter(text => text !== 'Recebi seu pedido de treino.')).toEqual(chunkWorkoutWhatsApp(expected, 3400));
    });
    it.each([
      ['Academia', 'Monte meu treino de academia', 'GYM_STRENGTH', 'GYM_BEGINNER'],
      ['Corrida', 'Quero um treino para correr na rua', 'RUNNING', 'RUNNING'],
      ['CrossFit', 'Monte um treino de CrossFit para mim', 'CROSSFIT', 'CROSSFIT'],
      ['Casa', 'Monte meu treino em casa sem equipamento', 'HOME_WORKOUT', 'HOME'],
    ] as const)('ordinary customer: %s asks only for missing weight and receives the requested workout once', async (label, request, modality, scenario) => {
      await prisma.user.update({
        where: { id: userId },
        data: { onboardingCompleted: true },
      });
      await prisma.conversationMemory.create({
        data: {
          userId,
          memoryType: 'LONG_TERM',
          sourceKey: ACTIVATION_ONBOARDING_PROFILE_SOURCE_KEY,
          summary: 'Onboarding concluído',
          relevanceScore: 1,
          generatedAt: at,
          content: {
            profile: {
              gender: 'FEMALE',
              birthDate: '1990-08-15',
              heightCm: 165,
              targetWeightKg: '72',
              activityLevel: 'LIGHT',
              goal: 'WEIGHT_LOSS',
            },
          },
        },
      });
      const inbound = (content: string) =>
        prisma.message.create({
          data: {
            conversationId,
            direction: 'INBOUND',
            type: 'TEXT',
            content,
            timestamp: new Date(),
          },
        });
      const generate = jest.fn(async ({generationInput}: {generationInput: GenerateWorkoutPlanV2Input}) => {
        expect(generationInput.recognizedContext?.modality).toMatchObject({value:modality});
        const fixture = weeklyProgramFixture(scenario);
        const candidate = compileWorkoutWeeklyProgram(JSON.stringify(fixture.program),fixture.context,fixture.strategy,fixture.blueprint);
        expect(candidate.modality).toBe(modality);
        const result = await persistence.persist(
          await pendingPlan({...fixture,candidate}, true),
        );
        return {
          kind: 'GENERATED',
          document: result.aggregate.document,
          projection: result.aggregate,
        };
      });
      const commands = workoutCommands(generate);
      expect((await prisma.user.findUniqueOrThrow({where:{id:userId}})).role).toBe('USER');
      await setField('TRAINING_MODALITY', modality === 'HOME_WORKOUT' ? 'Em casa' : label);
      if (modality === 'RUNNING') await setField('CURRENT_RUNNING_DISTANCE','2 km');
      await setField('TRAINING_EXPERIENCE', 'iniciante');
      await setField('WEEKLY_FREQUENCY', '3 vezes');
      await setField('SESSION_DURATION_MINUTES', '30 minutos');
      await prisma.coachProfileFieldValue.create({
        data: {
          userId,
          field: 'PHYSICAL_LIMITATIONS',
          valueType: 'TEXT_LIST',
          textListValue: [],
          status: 'CONFIRMED',
          source: 'USER_REPORTED',
          confirmationState: 'CONFIRMED',
          confirmedAt: at,
          definitionVersion: 1,
          referenceDate: at,
          operationKey: 'local-confirmed-limitations',
        },
      });
      await setField('AVAILABLE_TRAINING_DAYS', 'segunda quarta sexta');
      const root = await inbound(request);
      expect(await commands.processTextMessage({ userId, messageId: root.id })).toMatchObject({intent:'WORKOUT'});
      const prompts = await prisma.outboundMessage.findMany({
        where: { userId, sourceMessageId: root.id },
      });
      expect(prompts.map((p) => p.content)).toEqual(['Quanto você pesa hoje?']);
      await prisma.outboundMessage.update({
        where: { id: prompts[0].id },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          externalMessageId: 'test-question',
        },
      });
      await acquisition.afterOutboundSent(prompts[0].id);
      const answer = await inbound('Estou com 78,5 kg');
      const resume = await acquisition.captureActiveResponse({
        userId,
        messageId: answer.id,
      });
      expect(resume).toMatchObject({
        persisted: true,
        originalRequestMessageId: root.id,
        continuationMessageId: answer.id,
        originalIntent: 'WORKOUT',
      });
      const continuation = {
        userId,
        messageId: resume.continuationMessageId!,
        planningContinuation: {
          originalRequestMessageId: resume.originalRequestMessageId!,
          intent: 'WORKOUT' as const,
        },
      };
      await commands.processTextMessage(continuation);
      await commands.processTextMessage(continuation);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(await prisma.outboundMessage.count({where:{userId,responseType:'PROFILE_ACQUISITION'}})).toBe(1);
      const profile = await prisma.fitnessProfile.findUniqueOrThrow({
        where: { userId },
      });
      expect(profile.currentWeightKg.toString()).toBe('78.5');
      expect(profile.heightCm).toBe(165);
      expect(await prisma.workoutPlan.count({ where: { userId } })).toBe(1);
      const parts = await prisma.scheduledMessage.findMany({
        where: {
          userId,
          AND: [
            { context: { path: ['sourceMessageId'], equals: answer.id } },
            { context: { path: ['source'], equals: 'WHATSAPP_COACH_COMMAND' } },
          ],
        },
        orderBy: { scheduledFor: 'asc' },
      });
      const generated = await generate.mock.results[0].value;
      expect(generated.document.modality).toBe(modality);
      const expectedText = new WorkoutPlanV2Formatter()
        .format(generated.document, {
          weekdays: generated.document.sessions.map(
            (session) =>
              generated.projection.days.find(
                (day) => day.dayNumber === session.sequence,
              )?.weekday ?? null,
          ),
        })
        .join('\n\n')
        .trimEnd();
      expect(parts.map((part) => part.content)).toEqual(
        chunkWorkoutWhatsApp(expectedText, 3400),
      );
      expect(parts.length).toBeGreaterThan(0);
      const sendText = jest.fn(
        async (_wire: { number: string; text: string }) => ({
          externalMessageId: 'local-wire-' + ++serial,
        }),
      );
      const sender = new AutomationService(
        db,
        {} as never,
        {} as never,
        { sendText } as never,
        new SubscriptionAccessService(db),
        bus,
        {} as never,
        {} as never,
        new CoachProactiveSchedulePolicy(),
      );
      for (let pass = 0; pass < 2; pass++) {
        for (const part of parts)
          await sender.sendScheduledMessage(
            part.id,
            new Date(Date.now() + 60000),
          );
      }
      expect(
        sendText.mock.calls.map(([wire]) => wire.text.split('\n\nRef. ')[0]),
      ).toEqual(parts.map((p) => p.content));
      expect(
        await prisma.scheduledMessage.count({
          where: { id: { in: parts.map((p) => p.id) }, status: 'SENT' },
        }),
      ).toBe(parts.length);
    });
    it('commits plan, AIJob, usage and outbox atomically and delivers persisted content once on replay', async () => {
      const input = await pendingPlan();
      const first = await persistence.persist(input);
      const replay = await persistence.persist(input);
      expect(first.aggregate.id).toBe(replay.aggregate.id);
      expect(
        await prisma.workoutPlan.count({ where: { userId, status: 'ACTIVE' } }),
      ).toBe(1);
      expect(
        (await prisma.aIJob.findUniqueOrThrow({ where: { id: jobId } })).status,
      ).toBe('COMPLETED');
      expect(
        await prisma.usageBucket.findFirstOrThrow({ where: { userId } }),
      ).toMatchObject({ used: 1, reserved: 0 });
      expect(await prisma.aIUsage.count({ where: { aiJobId: jobId } })).toBe(1);
      const source = await prisma.message.create({
        data: {
          id: 'workout-p0-local-generation-source',
          conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          content: 'monte meu treino',
          timestamp: at,
        },
      });
      const content = new WorkoutPlanV2Formatter()
        .format(first.aggregate.document)
        .join('\n\n');
      const commands = new CoachCommandService(
        db,
        {} as never,
        bus,
        {} as never,
      );
      await commands.deliverWorkoutCompletion({
        userId,
        messageId: source.id,
        aiJobId: jobId,
        content,
      });
      await commands.deliverWorkoutCompletion({
        userId,
        messageId: source.id,
        aiJobId: jobId,
        content,
      });
      expect(
        await prisma.coachMessage.count({ where: { userId, content } }),
      ).toBe(1);
      const parts = await prisma.scheduledMessage.findMany({
        where: {
          userId,
          context: { path: ['sourceMessageId'], equals: source.id },
        },
        orderBy: { scheduledFor: 'asc' },
      });
      expect(parts.map((part) => part.content)).toEqual(
        chunkWorkoutWhatsApp(content, 3400),
      );
      parts.forEach((part, index) =>
        expect(part.context).toMatchObject({
          partIndex: index,
          partCount: parts.length,
          deliveryMode: 'ORDERED_COACH_RESPONSE_BATCH',
        }),
      );
      expect(
        await prisma.outboxEvent.count({ where: { aggregateId: jobId } }),
      ).toBeGreaterThan(0);
      expect(first.aggregate.days.map((day) => day.weekday)).toEqual([
        'MONDAY',
        'WEDNESDAY',
        'FRIDAY',
      ]);
    });
    it('rolls back every effect when completion fails after plan creation', async () => {
      const input = await pendingPlan();
      jest
        .spyOn(bus, 'publish')
        .mockRejectedValueOnce(new Error('synthetic persistence interruption'));
      await expect(persistence.persist(input)).rejects.toThrow(
        'synthetic persistence interruption',
      );
      expect(await prisma.workoutPlan.count({ where: { userId } })).toBe(0);
      expect(
        (await prisma.aIJob.findUniqueOrThrow({ where: { id: jobId } })).status,
      ).toBe('PROCESSING');
      expect(
        await prisma.usageBucket.findFirstOrThrow({ where: { userId } }),
      ).toMatchObject({ used: 0, reserved: 1 });
      expect(await prisma.aIUsage.count({ where: { aiJobId: jobId } })).toBe(0);
    });
    it('serializes concurrent persistence for one user and rejects a different owner', async () => {
      const input = await pendingPlan();
      const [a, b] = await Promise.all([
        persistence.persist(input),
        persistence.persist(input),
      ]);
      expect(a.aggregate.id).toBe(b.aggregate.id);
      expect(
        await prisma.workoutPlan.count({ where: { aiJobId: jobId } }),
      ).toBe(1);
      await expect(
        persistence.persist({
          ...input,
          ownership: { userId: otherUserId, profileId },
        }),
      ).rejects.toThrow();
      expect(
        await prisma.workoutPlan.count({ where: { userId: otherUserId } }),
      ).toBe(0);
    });
    it('recovers a delivered failed request once and does not steal a later nutrition turn, including tied delivery times', async () => {
      const input = await pendingPlan();
      const clock = Date.now();
      const source = await prisma.message.create({
        data: {
          id: 'workout-p0-local-recovery-source',
          conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          content: 'Monte um treino em casa 3x',
          timestamp: new Date(clock),
        },
      });
      const frozen = await new GenerateWorkoutPlanV2InputBuilder(
        builder,
        db,
      ).build({
        userId,
        profileId: input.ownership.profileId,
        snapshot: await builder.build(userId, new Date(clock)),
        currentMessage: source.content,
        requestId: source.id,
        referenceDate: new Date(clock),
      });
      await prisma.aIJob.update({
        where: { id: jobId },
        data: {
          result: {
            durableTextOperation: {
              revision: DURABLE_TEXT_REVISION,
              requestInput: JSON.stringify(frozen.generationInput),
              executionContext: JSON.stringify({
                applicationInput: {
                  generationInput: frozen.generationInput,
                  ownership: input.ownership,
                  executionContext: {
                    correlationId: 'workout-p0-local-recovery',
                    sourceMessageId: source.id,
                  },
                },
              }),
              deadlineAt: new Date(clock + 60000).toISOString(),
              attempts: [],
              repairInput: null,
              initialValidated: true,
              accountingIssue: null,
            },
          },
        },
      });
      if (!input.generation.completion)
        throw new Error('Synthetic pending completion missing');
      await ai.failJob(
        jobId,
        new Error('Synthetic terminal failure'),
        input.generation.completion.response,
      );
      const rule = await prisma.automationRule.findUniqueOrThrow({
        where: { code: AUTOMATION_RULE_CODES.DAILY_COACH },
      });
      await prisma.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: rule.id,
          scheduledFor: new Date(clock),
          status: 'SENT',
          sentAt: new Date(clock + 100),
          content: 'Falha sintética de geração',
          context: { intent: 'WORKOUT', sourceMessageId: source.id },
        },
      });
      const followUp = await prisma.message.create({
        data: {
          id: 'workout-p0-local-frequency',
          conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          content: '3 vezes na semana',
          timestamp: new Date(clock + 1000),
        },
      });
      const commands = new CoachCommandService(
        db,
        {} as never,
        bus,
        {} as never,
        undefined,
        undefined,
        undefined,
        acquisition,
      );
      expect(
        await commands.processWorkoutFailureFollowUp({
          userId,
          messageId: followUp.id,
        }),
      ).toBe(true);
      const responseParts = await prisma.scheduledMessage.findMany({
        where: {
          userId,
          context: { path: ['sourceMessageId'], equals: followUp.id },
        },
      });
      expect(responseParts).toHaveLength(1);
      await prisma.scheduledMessage.update({
        where: { id: responseParts[0].id },
        data: { status: 'SENT', sentAt: new Date(clock + 1100) },
      });
      expect(
        await commands.processWorkoutFailureFollowUp({
          userId,
          messageId: followUp.id,
        }),
      ).toBe(true);
      expect(await prisma.coachMessage.count({ where: { userId } })).toBe(1);
      expect(
        await prisma.scheduledMessage.count({
          where: {
            userId,
            context: { path: ['sourceMessageId'], equals: followUp.id },
          },
        }),
      ).toBe(1);
      const before = await prisma.coachProfileFieldValue.findFirstOrThrow({
        where: { userId, field: 'WEEKLY_FREQUENCY', isActive: true },
      });
      expect(before).toMatchObject({
        integerValue: 3,
        source: 'USER_REPORTED',
      });
      const otherTurn = await prisma.message.create({
        data: {
          id: 'workout-p0-local-other-topic',
          conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          content: '4x',
          timestamp: new Date(clock + 3000),
        },
      });
      await prisma.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: rule.id,
          scheduledFor: new Date(clock + 2000),
          status: 'SENT',
          sentAt: new Date(clock + 2100),
          content: 'Quantas refeições?',
          context: { intent: 'DIET', sourceMessageId: otherTurn.id },
        },
      });
      expect(
        await commands.processWorkoutFailureFollowUp({
          userId,
          messageId: otherTurn.id,
        }),
      ).toBe(false);
      await prisma.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: rule.id,
          scheduledFor: new Date(clock + 2001),
          status: 'SENT',
          sentAt: new Date(clock + 2100),
          content: 'Mensagem sintética simultânea',
          context: { intent: 'WORKOUT', sourceMessageId: source.id },
        },
      });
      expect(
        await commands.processWorkoutFailureFollowUp({
          userId,
          messageId: otherTurn.id,
        }),
      ).toBe(false);
      expect(
        (
          await prisma.coachProfileFieldValue.findFirstOrThrow({
            where: { userId, field: 'WEEKLY_FREQUENCY', isActive: true },
          })
        ).id,
      ).toBe(before.id);
      expect(
        (await prisma.aIJob.findUniqueOrThrow({ where: { id: jobId } })).status,
      ).toBe('FAILED');
      expect(await prisma.workoutPlan.count({ where: { userId } })).toBe(0);
      expect(
        await prisma.usageBucket.findFirstOrThrow({ where: { userId } }),
      ).toMatchObject({ used: 0, reserved: 0 });
      expect(await prisma.aIUsage.count({ where: { aiJobId: jobId } })).toBe(1);
    });

    it('does not persist or complete a terminal FAILED operation', async () => {
      const input = await pendingPlan();
      if (!input.generation.completion)
        throw new Error('Synthetic pending completion missing');
      await ai.failJob(
        jobId,
        new Error('Synthetic terminal failure'),
        input.generation.completion.response,
      );
      await expect(persistence.persist(input)).rejects.toThrow();
      expect(await prisma.workoutPlan.count({ where: { userId } })).toBe(0);
      expect(
        (await prisma.aIJob.findUniqueOrThrow({ where: { id: jobId } })).status,
      ).toBe('FAILED');
      expect(
        await prisma.usageBucket.findFirstOrThrow({ where: { userId } }),
      ).toMatchObject({ used: 0, reserved: 0 });
      expect(
        await prisma.usageEvent.findFirstOrThrow({ where: { aiJobId: jobId } }),
      ).toMatchObject({ status: 'REVERSED' });
    });
  },
);
