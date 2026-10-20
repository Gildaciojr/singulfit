import { ConversationDailyQueryService } from '../runtime/conversation-daily-query.service';
import { NutritionIntakeLedgerService } from '../../nutrition/nutrition-intake-ledger.service';
import { CoachWeeklySnapshotService } from '../../automation/coach-weekly-snapshot.service';
import { NutritionConsumptionSummaryService } from '../../nutrition/nutrition-consumption-summary.service';
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { AudioConversationService } from '../../audio/audio-conversation.service';
import { AUDIO_UNAVAILABLE_SOURCE } from '../../audio/audio-notice.constants';
import {
  AudioTranscriptionGateway,
  AudioTranscriptionError,
} from '../../audio/audio-transcription.gateway';
import type { AudioTranscriptionRequest } from '../../audio/audio-transcription.gateway';
import { opusSilenceFixture } from '../../audio/audio.fixture';
import { MediaService } from '../../storage/media.service';
import { SecureMediaDownloader } from '../../storage/secure-media-downloader';
import { Readable } from 'node:stream';
import { MessagesService } from '../../whatsapp/messages.service';
import { ConversationsService } from '../../whatsapp/conversations.service';
import { EvolutionWebhookService } from '../../evolution/evolution-webhook.service';
import type { EvolutionGateway } from '../../evolution/evolution.gateway';
import type { UsersService } from '../../users/users.service';
import type { SubscriptionsService } from '../../subscriptions/subscriptions.service';
import { CurrentNutritionPlanReaderService } from '../../diet/current-nutrition-plan-reader.service';
import { CanonicalNutritionPlanPresenterService } from '../../diet/canonical-nutrition-plan-presenter.service';
import { NutritionPlanV2PersistenceValidator } from '../../diet/v2/persistence/nutrition-plan-v2-persistence.validator';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Prisma, PrismaClient } from '@prisma/client';
import { ConversationModule } from '../conversation.module';
import { ConversationContinuationService } from '../runtime/conversation-continuation.service';
import type { ContinuationInterpretation } from '../runtime/conversation-continuation-semantics.service';
import { ConversationContinuationSemanticsService } from '../runtime/conversation-continuation-semantics.service';
import { ConversationContinuationStore } from '../runtime/conversation-continuation.store';
import { ConversationQAFollowUpContextService } from '../runtime/conversation-qa-follow-up-context.service';
import { ConversationPublicAnswerBoundaryService } from '../runtime/conversation-public-answer-boundary.service';
import { ConversationRuntimeOperationalConfigService } from '../runtime/conversation-runtime-operational-config.service';
import { ConversationRuntimeService } from '../runtime/conversation-runtime.service';
import { ConversationRuntimeIntegrationService } from '../runtime/conversation-runtime-integration.service';
import { ConversationRuntimeAuditService } from '../runtime/conversation-runtime-audit.service';
import { ConversationOfficialSelectionService } from '../runtime/conversation-official-selection.service';
import { ConversationShadowComparatorService } from '../runtime/conversation-shadow-comparator.service';
import { ConversationTurnContextBuilderService } from '../runtime/conversation-turn-context-builder.service';
import { ConversationQAExecutorService } from '../runtime/conversation-qa-executor.service';
import { ConversationNutritionDeterministicAnswerService } from '../runtime/conversation-nutrition-deterministic-answer.service';
import { ConversationExecutionBridgeService } from '../runtime/conversation-execution-bridge.service';
import { ConversationResponsePayloadBuilder } from '../runtime/conversation-response-payload.builder';
import { ConversationLanguageRealizerService } from '../runtime/conversation-language-realizer.service';
import { ConversationResponseFormatterService } from '../runtime/conversation-response-formatter.service';
import { ConversationResponseValidatorService } from '../runtime/conversation-response-validator.service';
import { ConversationUnderstandingService } from '../understanding/conversation-understanding.service';
import { ConversationMessageNormalizerService } from '../understanding/conversation-message-normalizer.service';
import { ConversationEntityRecognizerService } from '../understanding/conversation-entity-recognizer.service';
import { ConversationSafetyDetectorService } from '../understanding/conversation-safety-detector.service';
import { ConversationRoutingDecisionService } from '../routing/conversation-routing-decision.service';
import { CoachProfileSnapshotConversationAdapter } from '../adapters/coach-profile-snapshot.adapter';
import { ProfileAcquisitionDecisionConversationAdapter } from '../adapters/profile-acquisition-decision.adapter';
import { CoachConversationHumanContextBuilder } from '../../context/coach-conversation-human-context.builder';
import type { CoachProfileSnapshotBuilder } from '../../context/coach-profile-snapshot.builder';
import type { CoachAdaptiveProfileCollectorService } from '../../context/coach-adaptive-profile-collector.service';
import type { ProfileQuestionSpecificationService } from '../../context/profile-acquisition/profile-question.service';
import { ConversationCurrentNutritionContextService } from '../runtime/conversation-current-nutrition-context.service';
import { PersonalizedCoachContextService } from '../runtime/personalized-coach-context.service';
import type { CurrentWorkoutPlanReaderService } from '../../workout/v2/current-workout-plan-reader.service';
import type { ConversationAIService } from '../../ai/conversation-ai.service';
import { AIService } from '../../ai/ai.service';
import { AIUsageService, RecordAIUsageInput } from '../../ai/ai-usage.service';
import { OpenAIGateway } from '../../ai/openai.gateway';
import type { OpenAITextRequest } from '../../ai/interfaces/openai.interface';
import type { PromptService } from '../../ai/prompt.service';
import { EntitlementsService } from '../../entitlements/entitlements.service';
import { SubscriptionAccessService } from '../../subscriptions/subscription-access.service';
import { AIRecoveryService } from '../../ai/ai-recovery.service';
import type { EventService } from '../../observability/event.service';
import { ReservationService } from '../../entitlements/reservation.service';
import { UsageService } from '../../usage/usage.service';
import { IntegrationEventHandlersService } from '../../event-bus/integration-event-handlers.service';
import { EventHandlerRegistry } from '../../event-bus/event-handler.registry';
import { INTERNAL_EVENT } from '../../event-bus/event-bus.constants';
import type { OutboxEventHandler } from '../../event-bus/event-bus.interfaces';
import { EventBusService } from '../../event-bus/event-bus.service';
import { AuditService } from '../../observability/audit.service';
import { CoachCommandService } from '../../automation/coach-command.service';
import type { CoachPlanningExecutionService } from '../../automation/coach-planning-execution.service';
import type { ConversationGoalShadowPipelineService } from '../../automation/conversation-goal-shadow-pipeline.service';
import { AutomationService } from '../../automation/automation.service';
import { CoachProactiveSchedulePolicy } from '../../automation/coach-proactive-schedule.policy';
import type { PrismaService } from '../../prisma/prisma.service';
import { ACTIVE_CONVERSATION_QA_PROMPT } from '../runtime/conversation-qa-capability';
import { nutritionAdviceFoodViolation } from '../runtime/nutrition-advice.policy';
import { continuation } from '../runtime/conversation-continuation.contract';
import {
  knownDatum,
  routingSnapshot,
  readyAdaptiveDecision,
} from './conversation-routing.fixtures';
import type { PublicNutritionResponse } from '../../diet/v2/presentation/public-nutrition-response.contract';

const url = process.env.CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL;
const integration = url ? describe : describe.skip;
const realCalories =
  'O treino de academia que você montou para mim, com 4 sessões semanais de aproximadamente 60 minutos, pode me fazer gastar quantas calorias em média por sessão? Considere meu peso de 95 kg.';
const firstDinner =
  'Uma boa alternativa para o jantar é arroz branco com peito de frango grelhado e abobrinha refogada. Outra alternativa é macarrão com bife bovino grelhado.';
const secondDinner =
  'Uma outra opção é arroz branco com peito de frango grelhado e alface e pepino. Também arroz branco com carne bovina e abobrinha.';
const newDinner =
  'Uma ideia aproximada é batata assada com peixe e salada de pepino.';
const answer = (text: string, domain = 'NUTRITION') => ({
  disposition: 'ANSWER',
  domain,
  answer: text,
  followUpQuestion: null,
  grounding: 'MIXED',
  confidence: 'HIGH',
});
const composition = (
  quote: string,
  mainIngredients: string[],
  mainProtein: string | null,
  accompaniments: string[] = [],
) => ({
  quote,
  mainIngredients,
  mainProtein,
  accompaniments,
  preparation: null,
});

integration(
  'Consolidated P0 production incidents (isolated PostgreSQL, controlled provider)',
  () => {
    const db = new PrismaClient({
      datasources: {
        db: {
          url: url ?? 'postgresql://disabled:disabled@127.0.0.1:1/disabled',
        },
      },
    });
    const prisma = db as unknown as PrismaService;
    let module: TestingModule;
    let userId: string;
    let foreignId: string;
    let conversationId: string;
    let command: CoachCommandService;
    let quotaReadsEnabled: boolean;
    let automation: AutomationService;
    let handleInbound: OutboxEventHandler;
    let handleMedia: OutboxEventHandler;
    let audioService: AudioConversationService;
    let audioUsage: AIUsageService;
    let audioCommercialUsage: UsageService;
    let audioEntitlements: EntitlementsService;
    let audioPlanId: string;
    let audioWebhook: EvolutionWebhookService;
    let audioMedia: MediaService;
    let audioAllowed: boolean;
    let audioRolloutValues: Record<string, unknown>;
    const audioProvider = { configuration: jest.fn(), transcribe: jest.fn() };
    const audioDownload = jest.fn();
    const audioObjects = new Map<string, Buffer>();
    let promptId: string;
    let ruleId: string;
    let hydrationRuleId: string;
    let at: Date;
    let turnBuilder: ConversationTurnContextBuilderService;
    let continuationService: ConversationContinuationService;
    const createdRules: string[] = [];
    const provider = { createTextResponse: jest.fn() };
    const outputs: unknown[] = [];
    const interpretationOutputs: ContinuationInterpretation[] = [];
    const send = jest.fn();
    const planning = { execute: jest.fn() };
    let initialPlans: string;
    let snapshot: ReturnType<typeof routingSnapshot>;
    const plan: PublicNutritionResponse = {
      title: 'Plano alimentar de teste',
      summary: 'Estrutura diária',
      energyTargetKcal: 2440,
      days: Array.from({ length: 7 }, () => ({
        meals: [
          {
            name: 'Jantar',
            items: [
              { name: 'Arroz branco', quantity: '4 colheres' },
              { name: 'Peito de frango grelhado', quantity: '120 g' },
              { name: 'Abobrinha', quantity: '1 porção' },
              { name: 'Feijão', quantity: '1 concha' },
            ],
          },
        ],
      })),
      substitutions: [],
      hydrationGuidance: [],
      generalGuidance: [],
      adaptationGuidance: [],
      safetyGuidance: [],
    };
    beforeAll(async () => {
      const target = new URL(url!);
      if (
        !['127.0.0.1', 'localhost'].includes(target.hostname) ||
        !target.port ||
        !target.pathname.includes('consolidated')
      )
        throw new Error(
          'Explicit isolated local consolidated test DB required',
        );
      await db.message.findFirst({ where: { id: 'schema-check-only' } });
      module = await Test.createTestingModule({
        imports: [ConversationModule],
      }).compile();
      for (const code of ['DAILY_COACH', 'HYDRATION_REMINDER']) {
        let row = await db.automationRule.findUnique({ where: { code } });
        if (!row) {
          row = await db.automationRule.create({
            data: { code, name: 'Isolated regression rule' },
          });
          createdRules.push(row.id);
        }
        if (code === 'DAILY_COACH') ruleId = row.id;
        else hydrationRuleId = row.id;
      }
      promptId = (
        await db.promptVersion.create({
          data: {
            name: ACTIVE_CONVERSATION_QA_PROMPT.name,
            version: 9001,
            prompt: ACTIVE_CONVERSATION_QA_PROMPT.instructions,
            model: 'TEXT',
            isActive: true,
          },
        })
      ).id;
    });
    beforeEach(async () => {
      quotaReadsEnabled = false;
      provider.createTextResponse.mockReset();
      send.mockReset();
      planning.execute.mockReset();
      outputs.length = 0;
      interpretationOutputs.length = 0;
      at = new Date(Date.now() - 60_000);
      userId = (
        await db.user.create({
          data: { phone: `p0-test-${randomUUID()}`, onboardingCompleted: true },
        })
      ).id;
      foreignId = (
        await db.user.create({
          data: {
            phone: `p0-foreign-${randomUUID()}`,
            onboardingCompleted: true,
          },
        })
      ).id;
      conversationId = (
        await db.conversation.create({
          data: {
            userId,
            phoneNumber:
              '+999' +
              BigInt('0x' + randomUUID().replace(/-/gu, '').slice(0, 12))
                .toString()
                .slice(0, 10),
          },
        })
      ).id;
      const audioPlan = await db.plan.upsert({
        where: {
          type_contractVersion: { type: 'BASIC', contractVersion: 'legacy-v1' },
        },
        update: {},
        create: {
          type: 'BASIC',
          name: 'Isolated quota Basic',
          price: 29.9,
          imageLimit: 5,
        },
      });
      audioPlanId = audioPlan.id;
      const audioDefinition = await db.entitlementDefinition.upsert({
        where: { code: 'AUDIO_TRANSCRIPTION' },
        update: {},
        create: { code: 'AUDIO_TRANSCRIPTION', name: 'Isolated audio quota' },
      });
      await db.planEntitlement.upsert({
        where: {
          planId_entitlementId: {
            planId: audioPlan.id,
            entitlementId: audioDefinition.id,
          },
        },
        update: { value: 30, unlimited: false },
        create: {
          planId: audioPlan.id,
          entitlementId: audioDefinition.id,
          value: 30,
          unlimited: false,
        },
      });
      await db.subscription.create({
        data: {
          userId,
          planId: audioPlan.id,
          status: 'ACTIVE',
          amount: 29.9,
          currentPeriodStart: new Date(Date.now() - 86400000),
          currentPeriodEnd: new Date(Date.now() + 30 * 86400000),
        },
      });
      const profile = await db.fitnessProfile.create({
        data: {
          userId,
          gender: 'MALE',
          birthDate: new Date('1990-01-01'),
          heightCm: 180,
          currentWeightKg: 95,
          targetWeightKg: 85,
          activityLevel: 'MODERATE',
          goal: 'WEIGHT_LOSS',
        },
      });
      await db.workoutPlan.create({
        data: {
          userId,
          profileId: profile.id,
          title: 'Quatro sessões de academia',
          objective: 'WEIGHT_LOSS',
        },
      });
      await db.workoutPlan.create({
        data: {
          userId,
          profileId: profile.id,
          title: 'Treino anterior',
          objective: 'WEIGHT_LOSS',
          status: 'ARCHIVED',
        },
      });
      const dietJob = await db.aIJob.create({
        data: {
          userId,
          type: 'DIET',
          promptVersionId: promptId,
          status: 'COMPLETED',
          startedAt: at,
          completedAt: at,
        },
      });
      await db.dietPlan.create({
        data: {
          userId,
          profileId: profile.id,
          aiJobId: dietJob.id,
          title: plan.title,
          objective: 'WEIGHT_LOSS',
          dailyCaloriesTarget: 2440,
          proteinTarget: 150,
          carbsTarget: 250,
          fatTarget: 70,
          // Persist the same synthetic recipe supplied to the conversation;
          // an ACTIVE header alone is not evidence of registered foods.
          meals: {
            create: [
              {
                name: 'Jantar',
                order: 1,
                caloriesTarget: 600,
                items: {
                  create: plan.days[0].meals[0].items.map((item) => ({
                    foodName: item.name,
                    quantity: item.quantity,
                    calories: 150,
                    protein: 10,
                    carbs: 15,
                    fat: 5,
                  })),
                },
              },
            ],
          },
        },
      });
      initialPlans = JSON.stringify(
        await Promise.all([
          db.workoutPlan.findMany({
            where: { userId },
            orderBy: { id: 'asc' },
          }),
          db.dietPlan.findMany({ where: { userId } }),
        ]),
      );
      const base = routingSnapshot({
        dietAvailable: true,
        workoutAvailable: true,
      });
      snapshot = {
        ...base,
        identity: { ...base.identity, userId: knownDatum(userId) },
        physical: { ...base.physical, currentWeightKg: knownDatum(95) },
        referenceDate: at.toISOString(),
      };
      const snapshots = {
        build: () => Promise.resolve(snapshot),
      } as unknown as CoachProfileSnapshotBuilder;
      const config = new ConversationRuntimeOperationalConfigService({
        get: (key: string) =>
          (
            ({
              CONVERSATION_RUNTIME_MODE: 'PRIMARY',
              CONVERSATION_RUNTIME_KILL_SWITCH: 'false',
              CONVERSATION_RUNTIME_TIMEOUT_MS: '25000',
            }) as Record<string, string>
          )[key],
      } as unknown as ConfigService);
      const boundary = new ConversationPublicAnswerBoundaryService();
      const followUp = new ConversationQAFollowUpContextService(
        prisma,
        boundary,
      );
      const nutrition = new ConversationCurrentNutritionContextService(
        new CurrentNutritionPlanReaderService(
          prisma,
          new NutritionPlanV2PersistenceValidator(),
        ),
        new CanonicalNutritionPlanPresenterService(),
      );
      const eventBus = new EventBusService(prisma);
      const aiUsage = {
        recordInTransaction: async (
          tx: Prisma.TransactionClient,
          input: RecordAIUsageInput,
        ) =>
          tx.aIUsage.upsert({
            where: { aiJobId: input.aiJobId },
            create: {
              userId: input.userId,
              aiJobId: input.aiJobId,
              model: input.model,
              promptTokens: input.promptTokens,
              completionTokens: input.completionTokens,
              totalTokens: input.totalTokens,
              estimatedCost: 0,
              usageDate: new Date(),
            },
            update: {},
          }),
      } as unknown as AIUsageService;
      const ai = new AIService(
        prisma,
        {
          getActive: () =>
            db.promptVersion.findUniqueOrThrow({ where: { id: promptId } }),
        } as unknown as PromptService,
        provider as unknown as OpenAIGateway,
        aiUsage,
        {} as ReservationService,
        {
          confirmInTransaction: jest.fn(),
          reverseInTransaction: jest.fn(),
        } as unknown as UsageService,
        {
          get: (_key: string, fallback: string) => fallback,
        } as unknown as ConfigService,
        eventBus,
      );
      provider.createTextResponse.mockImplementation(
        (request: OpenAITextRequest) => {
          expect(request.jsonSchema).toBeDefined();
          const result = outputs.shift();
          if (!result) throw new Error('Unexpected extra provider call');
          return Promise.resolve({
            responseId: randomUUID(),
            model: 'controlled-model',
            outputText: JSON.stringify(result),
            promptTokens: 100,
            completionTokens: 20,
            totalTokens: 120,
          });
        },
      );
      const personalized = {
        build: async (input: {
          userId: string;
          conversationId: string;
          messageId: string;
        }) => {
          const source = await db.message.findFirst({
            where: {
              id: input.messageId,
              conversationId: input.conversationId,
              conversation: { userId: input.userId },
            },
          });
          if (!source) throw new Error('Context ownership mismatch');
          return {
            activeNutritionPlan: plan,
            activeWorkoutPlan: {
              title: 'Quatro sessões de academia',
              durationMinutes: 60,
              modality: 'GYM',
            },
            safety: {
              allergies: { status: 'KNOWN', value: ['PEANUT'] },
              physicalLimitations: snapshot.restrictions.physicalLimitations,
            },
            nutrition: {
              declaredFoodRejections: {
                status: 'KNOWN',
                value: ['tomate', 'beterraba'],
              },
            },
            physical: { currentWeightKg: { status: 'KNOWN', value: 95 } },
            currentDeclaration: source.content,
            relevantProgress: {
              recordedMealConsumption: { analyzedMealCount: 0 },
            },
          };
        },
        answer: () => null,
        validatesAnswer: (
          context: Parameters<
            PersonalizedCoachContextService['validatesAnswer']
          >[0],
          text: string,
        ) =>
          PersonalizedCoachContextService.prototype.validatesAnswer.call(
            personalized as unknown as PersonalizedCoachContextService,
            context,
            text,
          ) === true,
        record: (value: unknown) =>
          !!value && typeof value === 'object' && !Array.isArray(value),
      } as unknown as PersonalizedCoachContextService;
      const qa = new ConversationQAExecutorService(
        ai,
        prisma,
        nutrition,
        boundary,
        new ConversationNutritionDeterministicAnswerService(),
        personalized,
        provider as unknown as OpenAIGateway,
      );
      const builder = new ConversationTurnContextBuilderService(
        prisma,
        snapshots,
        {
          decide: () => readyAdaptiveDecision(),
        } as unknown as CoachAdaptiveProfileCollectorService,
        module.get(CoachProfileSnapshotConversationAdapter),
        module.get(ProfileAcquisitionDecisionConversationAdapter),
        {} as ProfileQuestionSpecificationService,
        new CoachConversationHumanContextBuilder(),
        module.get(ConversationMessageNormalizerService),
        module.get(ConversationEntityRecognizerService),
        followUp,
      );
      turnBuilder = builder;
      const runtime = new ConversationRuntimeService(
        config,
        builder,
        module.get(ConversationUnderstandingService),
        module.get(ConversationRoutingDecisionService),
      );
      const bridge = new ConversationExecutionBridgeService(
        new ConversationResponsePayloadBuilder(),
        new ConversationLanguageRealizerService(),
        new ConversationResponseFormatterService(),
        new ConversationResponseValidatorService(),
        qa,
      );
      const integration = new ConversationRuntimeIntegrationService(
        config,
        runtime,
        bridge,
        new ConversationOfficialSelectionService(),
        new ConversationShadowComparatorService(),
        new ConversationRuntimeAuditService(new AuditService(prisma)),
      );
      const interpreter = new ConversationContinuationSemanticsService(
        {
          execute: (input: {
            payload: { text?: string; description?: string };
          }) =>
            Promise.resolve({
              status: 'COMPLETED',
              structuredOutput: input.payload.description
                ? {
                    adherence: 'INSUFFICIENT_INFORMATION',
                    content:
                      'Quais foram as porções dos alimentos que você relatou?',
                    dayIndex: null,
                    mealIndex: null,
                    matches: [],
                    unmatchedFoodQuotes: [],
                    reportedFoods: input.payload.description
                      .split(/,\s*|\s+e\s+/u)
                      .map((foodQuote) => ({ foodQuote, quantityQuote: null })),
                  }
                : (interpretationOutputs.shift() ?? {
                    action: input.payload.text?.includes('água')
                      ? 'HYDRATION_REPLY'
                      : 'INDEPENDENT',
                    day: 'UNRESOLVED',
                    consumption: 'UNKNOWN',
                    meal: 'UNKNOWN',
                    description: null,
                    hydrationGoal: false,
                    reference: input.payload.text?.includes('água')
                      ? 'PENDING'
                      : 'EXPLICIT',
                    workoutEffect: 'NONE',
                    response: input.payload.text?.includes('água')
                      ? 'Você já bebeu 1 litro de água hoje.'
                      : null,
                  }),
            }),
        } as unknown as ConversationAIService,
        boundary,
      );
      const continuations = new ConversationContinuationService(
        prisma,
        interpreter,
        {} as CurrentWorkoutPlanReaderService,
        nutrition,
        boundary,
        module.get(ConversationSafetyDetectorService),
        module.get(ConversationMessageNormalizerService),
        followUp,
        new ConversationContinuationStore(prisma, config),
        new NutritionIntakeLedgerService(prisma),
      );
      continuationService = continuations;
      const commercialQueries = new ConversationDailyQueryService(
        prisma,
        {} as NutritionConsumptionSummaryService,
        new CurrentNutritionPlanReaderService(
          prisma,
          new NutritionPlanV2PersistenceValidator(),
        ),
        new UsageService(
          prisma,
          new EntitlementsService(
            prisma,
            new SubscriptionAccessService(prisma),
          ),
        ),
      );
      command = new CoachCommandService(
        prisma,
        planning as unknown as CoachPlanningExecutionService,
        eventBus,
        {
          execute: () => Promise.resolve(undefined),
        } as unknown as ConversationGoalShadowPipelineService,
        integration,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          acceptsCommercialBalance: (text: string) =>
            quotaReadsEnabled &&
            commercialQueries.acceptsCommercialBalance(text),
          accepts: (text: string) =>
            quotaReadsEnabled && commercialQueries.accepts(text),
          answer: (
            input: Parameters<ConversationDailyQueryService['answer']>[0],
          ) =>
            quotaReadsEnabled
              ? commercialQueries.answer(input)
              : Promise.resolve(null),
        } as unknown as ConversationDailyQueryService,
        undefined,
        continuations,
        new NutritionIntakeLedgerService(prisma),
      );
      send.mockImplementation(() =>
        Promise.resolve({
          externalMessageId: randomUUID(),
        }),
      );
      automation = new AutomationService(
        prisma,
        {} as never,
        {} as never,
        { sendText: send } as never,
        { requireAccessInTransaction: jest.fn() } as never,
        eventBus,
        {} as never,
        {} as never,
        new CoachProactiveSchedulePolicy(),
      );
      audioAllowed = true;
      audioRolloutValues = {
        AUDIO_TRANSCRIPTION_MODE: 'CANARY',
        AUDIO_TRANSCRIPTION_CANARY_USER_IDS: userId,
        AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED: 'false',
      };
      audioProvider.configuration
        .mockReset()
        .mockReturnValue({ model: 'controlled-transcribe' });
      audioProvider.transcribe.mockReset();
      audioDownload.mockReset().mockResolvedValue({
        base64: opusSilenceFixture().toString('base64'),
        mimeType: 'audio/ogg; codecs=opus',
      });
      audioObjects.clear();
      audioMedia = new MediaService(
        prisma,
        new ConfigService({ MAX_AUDIO_SIZE_MB: '25' }),
        {} as SecureMediaDownloader,
        {
          store: ({ checksum, content }) => {
            audioObjects.set(checksum, content);
            return Promise.resolve({
              storagePath: checksum,
              deduplicated: false,
            });
          },
          open: (path) => {
            const content = audioObjects.get(path);
            if (!content) throw new Error('Missing controlled audio object');
            return Promise.resolve({
              stream: Readable.from(content),
              fileSize: content.length,
            });
          },
        },
      );
      audioUsage = new AIUsageService(
        prisma,
        new ConfigService({
          OPENAI_AUDIO_INPUT_COST_PER_1M_USD: '1',
          OPENAI_AUDIO_OUTPUT_COST_PER_1M_USD: '2',
        }),
      );
      audioEntitlements = new EntitlementsService(
        prisma,
        new SubscriptionAccessService(prisma),
      );
      audioCommercialUsage = new UsageService(prisma, audioEntitlements);
      const audioReservations = new ReservationService(
        prisma,
        audioEntitlements,
      );
      const audioAI = new AIService(
        prisma,
        {} as PromptService,
        {} as OpenAIGateway,
        audioUsage,
        audioReservations,
        audioCommercialUsage,
        new ConfigService(),
        eventBus,
      );
      audioService = new AudioConversationService(
        prisma,
        audioMedia,
        audioProvider as unknown as AudioTranscriptionGateway,
        audioAI,
        audioUsage,
        eventBus,
        {
          get: (key: string) => audioRolloutValues[key],
        } as unknown as ConfigService,
        audioReservations,
        audioCommercialUsage,
        audioEntitlements,
      );
      const conversations = new ConversationsService(prisma);
      audioWebhook = new EvolutionWebhookService(
        {
          validateWebhookSecret: () => undefined,
          getInstanceName: () => 'isolated-audio',
          getAudioBase64: audioDownload,
        } as unknown as EvolutionGateway,
        {
          findByWhatsAppPhone: () =>
            db.user.findUniqueOrThrow({ where: { id: userId } }),
        } as unknown as UsersService,
        {
          getMessagingSubscription: () => Promise.resolve(null),
        } as unknown as SubscriptionsService,
        conversations,
        new MessagesService(prisma, conversations),
        audioMedia,
        prisma,
        eventBus,
      );
      const registry = new EventHandlerRegistry();
      const handlers = new IntegrationEventHandlersService(
        registry,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        command,
        automation,
        {} as never,
        {
          processTextMessage: () => Promise.resolve({ handled: false }),
        } as never,
        {
          captureActiveResponse: () => Promise.resolve({ handled: false }),
        } as never,
        { authorizeOrNotify: () => Promise.resolve(audioAllowed) } as never,
        undefined,
        continuations,
        audioService,
      );
      handlers.onModuleInit();
      const handler = registry.get(
        INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
      );
      if (!handler) throw new Error('Real inbound handler missing');
      handleInbound = handler;
      const mediaHandler = registry.get(INTERNAL_EVENT.MEDIA_RECEIVED);
      if (!mediaHandler) throw new Error('Missing media handler');
      handleMedia = mediaHandler;
    });
    afterEach(async () => {
      if (userId) {
        await db.outboxEvent.deleteMany({
          where: { payload: { path: ['userId'], equals: userId } },
        });
        await db.auditLog.deleteMany({ where: { userId } });
        await db.user.delete({ where: { id: userId } });
      }
      if (foreignId) await db.user.delete({ where: { id: foreignId } });
    });
    afterAll(async () => {
      if (promptId) await db.promptVersion.delete({ where: { id: promptId } });
      if (createdRules.length)
        await db.automationRule.deleteMany({
          where: { id: { in: createdRules } },
        });
      if (module) await module.close();
      await db.$disconnect();
    });
    it('publishes real commercial balances without provider, effects or duplicate delivery', async () => {
      quotaReadsEnabled = true;
      for (const [code, limit] of [
        ['NUTRITION_PLAN_GENERATION', 2],
        ['WORKOUT_PLAN_GENERATION', 2],
        ['IMAGE_ANALYSIS', 30],
        ['AUDIO_TRANSCRIPTION', 30],
      ] as const) {
        const definition = await db.entitlementDefinition.upsert({
          where: { code },
          update: {},
          create: { code, name: 'Isolated quota fixture' },
        });
        await db.planEntitlement.upsert({
          where: {
            planId_entitlementId: {
              planId: audioPlanId,
              entitlementId: definition.id,
            },
          },
          update: { value: limit, unlimited: false },
          create: {
            planId: audioPlanId,
            entitlementId: definition.id,
            value: limit,
            unlimited: false,
          },
        });
      }
      const result = await inbound(
        'Quais são minhas cotas de fotos e áudios neste ciclo?',
      );
      expect(result.response.content).toContain('Fotos: 30 disponíveis de 30');
      expect(result.response.content).toContain('Áudios: 30 disponíveis de 30');
      expect(result.response.content).toContain(
        'Planos alimentares: 2 disponíveis de 2',
      );
      expect(provider.createTextResponse).not.toHaveBeenCalled();
      expect(await db.usageEvent.count({ where: { userId } })).toBe(0);
      expect(planning.execute).not.toHaveBeenCalled();
    });
    async function inbound(text: string, quote?: string, reportedAt?: Date) {
      at = reportedAt ?? new Date();
      const row = await db.message.create({
        data: {
          conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          content: text,
          timestamp: at,
          replyToExternalMessageId: quote,
        },
      });
      const event = await db.outboxEvent.create({
        data: {
          eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
          aggregateType: 'MESSAGE',
          aggregateId: row.id,
          payload: { userId, messageId: row.id },
        },
      });
      return deliverInbound(row, event);
    }
    async function deliverInbound(
      row: { id: string },
      event: Parameters<OutboxEventHandler>[0],
    ) {
      await handleInbound(event);
      await db.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'PROCESSED', processedAt: new Date() },
      });
      const response = await db.scheduledMessage.findFirstOrThrow({
        where: {
          userId,
          automationRuleId: ruleId,
          context: { path: ['sourceMessageId'], equals: row.id },
        },
      });
      // A delivery cannot predate the actual AIJob completion under load.
      const deliveredAt = new Date(Math.max(Date.now(), at.getTime() + 2000));
      await automation.sendScheduledMessage(response.id, deliveredAt);
      at = deliveredAt;
      const calls = provider.createTextResponse.mock.calls.length;
      const sends = send.mock.calls.length;
      await handleInbound(event);
      await automation.sendScheduledMessage(
        response.id,
        new Date(at.getTime() + 3000),
      );
      expect(provider.createTextResponse).toHaveBeenCalledTimes(calls);
      expect(send).toHaveBeenCalledTimes(sends);
      expect(
        await db.scheduledMessage.count({
          where: {
            userId,
            automationRuleId: ruleId,
            context: { path: ['sourceMessageId'], equals: row.id },
          },
        }),
      ).toBe(1);
      expect(
        await db.workoutPlan
          .findMany({ where: { userId }, orderBy: { id: 'asc' } })
          .then(async (workout) =>
            JSON.stringify([
              workout,
              await db.dietPlan.findMany({ where: { userId } }),
            ]),
          ),
      ).toBe(initialPlans);
      expect(planning.execute).not.toHaveBeenCalled();
      expect(
        await db.aIJob.count({
          where: {
            userId,
            messageId: row.id,
            type: { in: ['DIET', 'WORKOUT'] },
          },
        }),
      ).toBe(0);
      expect(
        await db.outboxEvent.count({
          where: {
            eventType: 'AUTOMATION_TRIGGERED',
            payload: { path: ['sourceMessageId'], equals: row.id },
          },
        }),
      ).toBe(1);
      expect(
        (
          await db.scheduledMessage.findUniqueOrThrow({
            where: { id: response.id },
          })
        ).status,
      ).toBe('SENT');
      return { inbound: row, response };
    }
    async function queuedAudio(
      options: {
        at?: Date;
        externalId?: string;
        mime?: string;
        content?: Buffer;
        download?: boolean;
      } = {},
    ) {
      at = options.at ?? new Date();
      const externalId = options.externalId ?? randomUUID();
      const payload = {
        event: 'messages.upsert',
        instance: 'isolated-audio',
        data: {
          key: {
            id: externalId,
            remoteJid: '5511987654321@s.whatsapp.net',
            fromMe: false,
          },
          messageTimestamp: Math.floor(at.getTime() / 1000),
          message: {
            audioMessage: {
              mimetype: options.mime ?? 'audio/ogg; codecs=opus',
              fileLength: (options.content ?? opusSilenceFixture()).length,
              url: 'https://cdn.example.test/encrypted.enc',
              ...(options.download
                ? {}
                : {
                    base64: (options.content ?? opusSilenceFixture()).toString(
                      'base64',
                    ),
                  }),
            },
          },
        },
      };
      // Link the synthetic conversation to the controlled sender, never an external account.
      await db.conversation.update({
        where: { id: conversationId },
        data: { remoteJid: payload.data.key.remoteJid },
      });
      await audioWebhook.handle(payload, 'synthetic-secret');
      const event = await db.evolutionInboundEvent.findUniqueOrThrow({
        where: {
          instanceName_externalMessageId: {
            instanceName: 'isolated-audio',
            externalMessageId: externalId,
          },
        },
      });
      await audioWebhook.processQueuedEvent(event.id);
      const source = await db.message.findUniqueOrThrow({
        where: {
          instanceName_externalMessageId: {
            instanceName: 'isolated-audio',
            externalMessageId: externalId,
          },
        },
      });
      const mediaEvent = await db.outboxEvent.findFirstOrThrow({
        where: {
          eventType: INTERNAL_EVENT.MEDIA_RECEIVED,
          payload: { path: ['messageId'], equals: source.id },
        },
      });
      return { payload, source, mediaEvent };
    }
    function transcript(text: string) {
      return {
        responseId: randomUUID(),
        model: 'controlled-transcribe',
        outputText: text,
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      };
    }
    async function deliverAudio(
      queued: Awaited<ReturnType<typeof queuedAudio>>,
    ) {
      await handleMedia(queued.mediaEvent);
      const job = await db.aIJob.findFirstOrThrow({
        where: { messageId: queued.source.id, type: 'AUDIO' },
      });
      expect(job.status).toBe('COMPLETED');
      expect(job.result).toMatchObject({
        sourceMessageId: queued.source.id,
        phase: 'PUBLISHED',
      });
      const projection = await db.message.findUniqueOrThrow({
        where: {
          instanceName_externalMessageId: {
            instanceName: 'INTERNAL_AUDIO_TRANSCRIPT',
            externalMessageId: queued.source.id,
          },
        },
      });
      expect(projection.type).toBe('TEXT');
      expect(projection.conversationId).toBe(conversationId);
      expect(
        (
          await db.message.findUniqueOrThrow({
            where: { id: queued.source.id },
          })
        ).type,
      ).toBe('AUDIO');
      const event = await db.outboxEvent.findUniqueOrThrow({
        where: {
          eventType_aggregateType_aggregateId: {
            eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
            aggregateType: 'MESSAGE',
            aggregateId: projection.id,
          },
        },
      });
      const response = await deliverInbound(projection, event);
      await handleMedia(queued.mediaEvent);
      expect(await db.aIUsage.count({ where: { aiJobId: job.id } })).toBe(1);
      expect(
        await db.aIJob.count({
          where: { messageId: queued.source.id, type: 'AUDIO' },
        }),
      ).toBe(1);
      return response;
    }
    it.each([
      'DEFAULT_OFF',
      'OFF',
      'CANARY_OTHER_USER',
      'CANARY_EMPTY',
      'CANARY_WILDCARD',
      'CANARY_CONTACT',
      'CANARY_EMAIL',
      'CANARY_PARTIAL_INVALID',
      'CANARY_TRAILING_COMMA',
      'MODE_INVALID',
      'MODE_NON_STRING',
      'ALLOWLIST_NON_STRING',
      'GLOBAL_UNAUTHORIZED',
      'GLOBAL_FLAG_INVALID',
      'GLOBAL_FLAG_NON_STRING',
      'GLOBAL_ALLOWLIST_INVALID',
    ])(
      'audio rollout %s answers original AUDIO and replay with one notice, without jobs, calls or clarification',
      async (scenario) => {
        switch (scenario) {
          case 'DEFAULT_OFF':
            audioRolloutValues = {};
            break;
          case 'OFF':
            audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'OFF';
            audioRolloutValues.AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED = 'true';
            break;
          case 'CANARY_OTHER_USER':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = foreignId;
            break;
          case 'CANARY_EMPTY':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = '';
            break;
          case 'CANARY_WILDCARD':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = '*';
            break;
          case 'CANARY_CONTACT':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS =
              '5511999999999';
            break;
          case 'CANARY_EMAIL':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS =
              'synthetic@example.invalid';
            break;
          case 'CANARY_PARTIAL_INVALID':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = `${userId},*`;
            break;
          case 'CANARY_TRAILING_COMMA':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = `${userId},`;
            break;
          case 'MODE_INVALID':
            audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'ON';
            break;
          case 'MODE_NON_STRING':
            audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = true;
            break;
          case 'ALLOWLIST_NON_STRING':
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = [userId];
            break;
          case 'GLOBAL_UNAUTHORIZED':
            audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'GLOBAL';
            delete audioRolloutValues.AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED;
            break;
          case 'GLOBAL_FLAG_INVALID':
            audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'GLOBAL';
            audioRolloutValues.AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED = 'yes';
            break;
          case 'GLOBAL_FLAG_NON_STRING':
            audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'GLOBAL';
            audioRolloutValues.AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED = true;
            break;
          case 'GLOBAL_ALLOWLIST_INVALID':
            audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'GLOBAL';
            audioRolloutValues.AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED = 'true';
            audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = '*';
            break;
        }
        const queued = await queuedAudio();
        const prompts = await db.promptVersion.count({
          where: { name: 'whatsapp_audio_transcription' },
        });
        const scheduled = await db.scheduledMessage.count({
          where: { userId },
        });
        await handleMedia(queued.mediaEvent);
        await handleMedia(queued.mediaEvent);
        // Calling the service directly must not bypass the consumer's rollout.
        await audioService.process({
          userId,
          messageId: queued.source.id,
          intakeError: true,
        });
        expect(audioProvider.configuration).not.toHaveBeenCalled();
        expect(audioProvider.transcribe).not.toHaveBeenCalled();
        expect(provider.createTextResponse).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(await db.aIJob.count({ where: { userId, type: 'AUDIO' } })).toBe(
          0,
        );
        expect(await db.aIUsage.count({ where: { userId } })).toBe(0);
        expect(
          await db.promptVersion.count({
            where: { name: 'whatsapp_audio_transcription' },
          }),
        ).toBe(prompts);
        // Off answers once with the fixed text notice, never a transcription clarification.
        expect(await db.scheduledMessage.count({ where: { userId } })).toBe(
          scheduled + 1,
        );
        const notices = await db.scheduledMessage.findMany({
          where: {
            userId,
            context: {
              path: ['audioSourceMessageId'],
              equals: queued.source.id,
            },
          },
        });
        expect(notices).toHaveLength(1);
        expect(notices[0].context).toEqual({
          source: AUDIO_UNAVAILABLE_SOURCE,
          audioSourceMessageId: queued.source.id,
        });
        expect(notices[0].content).toContain('Ainda não consigo ouvir áudios');
        expect(
          await db.message.count({
            where: {
              instanceName: 'INTERNAL_AUDIO_TRANSCRIPT',
              externalMessageId: queued.source.id,
            },
          }),
        ).toBe(0);
        expect(
          (
            await db.message.findUniqueOrThrow({
              where: { id: queued.source.id },
            })
          ).type,
        ).toBe('AUDIO');
      },
    );
    it('CANARY activates only its internal user and OFF preserves a completed replay without new effects', async () => {
      audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = ` ${userId.toUpperCase()} `;
      expect(audioService.isEnabledForUser(userId)).toBe(true);
      expect(audioService.isEnabledForUser(foreignId)).toBe(false);
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Já bebi água hoje'),
      );
      const queued = await queuedAudio();
      await deliverAudio(queued);
      const sends = send.mock.calls.length;
      const jobs = await db.aIJob.count({ where: { userId } });
      const scheduled = await db.scheduledMessage.count({ where: { userId } });
      audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'OFF';
      await handleMedia(queued.mediaEvent);
      await audioService.process({ userId, messageId: queued.source.id });
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(sends);
      expect(await db.aIJob.count({ where: { userId } })).toBe(jobs);
      expect(await db.scheduledMessage.count({ where: { userId } })).toBe(
        scheduled,
      );
    });
    it('GLOBAL requires both explicit switches and still enforces AUDIO ownership', async () => {
      audioRolloutValues.AUDIO_TRANSCRIPTION_MODE = 'GLOBAL';
      expect(audioService.isEnabledForUser(userId)).toBe(false);
      audioRolloutValues.AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED = 'true';
      expect(audioService.isEnabledForUser(userId)).toBe(true);
      expect(audioService.isEnabledForUser(foreignId)).toBe(true);
      expect(audioService.isEnabledForUser('5511999999999')).toBe(false);
      const queued = await queuedAudio();
      await expect(
        audioService.process({
          userId: foreignId,
          messageId: queued.source.id,
        }),
      ).rejects.toThrow('ownership');
      expect(audioProvider.transcribe).not.toHaveBeenCalled();
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Já bebi água hoje'),
      );
      await deliverAudio(queued);
    });
    it('audio follows webhook, transcription, canonical QA and controlled WhatsApp delivery once', async () => {
      outputs.push(
        answer('Uma ideia geral para jantar é arroz com peixe e pepino.'),
      );
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Me dá uma dica de jantar'),
      );
      const queued = await queuedAudio({ download: true });
      await audioWebhook.handle(queued.payload, 'synthetic-secret');
      const turn = await deliverAudio(queued);
      expect(turn.response.content).toContain('peixe');
      expect(audioDownload).toHaveBeenCalledTimes(1);
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
      expect(
        await db.message.count({
          where: {
            instanceName: 'isolated-audio',
            externalMessageId: queued.source.externalMessageId,
          },
        }),
      ).toBe(1);
      expect(
        JSON.parse(provider.createTextResponse.mock.calls[0][0].input),
      ).toMatchObject({ request: 'Me dá uma dica de jantar' });
    });
    it('audio consults the registered diet without generating or changing plans', async () => {
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Me mostra minha dieta atual'),
      );
      const turn = await deliverAudio(await queuedAudio());
      expect(turn.response.content).toContain(plan.title);
      expect(provider.createTextResponse).not.toHaveBeenCalled();
    });
    it('audio water report uses canonical hydration without claiming tracking', async () => {
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Já bebi 1 litro de água hoje'),
      );
      const turn = await deliverAudio(await queuedAudio());
      expect(turn.response.content).toContain('ao longo do dia');
      expect(turn.response.content).not.toMatch(/registrei|meta.*atingida/iu);
      expect(provider.createTextResponse).not.toHaveBeenCalled();
    });
    it('text audio text preserves temporary food unavailability and safe substitutions', async () => {
      outputs.push(answer('Uma ideia geral de jantar é arroz com frango.'));
      await inbound('Me dá uma dica de jantar');
      outputs.push(answer('Uma ideia aproximada é arroz com ovo.'));
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Não tenho frango'),
      );
      await deliverAudio(await queuedAudio());
      outputs.push(answer('Uma ideia geral depois do treino é pão com ovo.'));
      const next = await inbound('O que posso comer depois do treino?');
      expect(next.response.content).not.toContain('frango');
      expect(
        JSON.parse(provider.createTextResponse.mock.calls.at(-1)![0].input),
      ).toMatchObject({
        nutritionGuidance: {
          temporarilyUnavailableFoods: expect.arrayContaining(['frango']),
        },
      });
    });
    it('audio workout guidance keeps physical restrictions in the contextual executor', async () => {
      snapshot = {
        ...snapshot,
        restrictions: {
          ...snapshot.restrictions,
          physicalLimitations: knownDatum([
            {
              type: 'KNEE_PAIN',
              description: 'Dor no joelho',
              source: 'USER',
            },
          ]),
        },
      };
      outputs.push(
        answer(
          'Com dor no joelho, respeite seus limites e converse com o profissional que acompanha você.',
          'WORKOUT',
        ),
      );
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript(
          'Como adaptar meu treino de academia às minhas limitações físicas?',
        ),
      );
      const turn = await deliverAudio(await queuedAudio());
      expect(turn.response.content).toContain('joelho');
      expect(
        JSON.stringify(
          JSON.parse(provider.createTextResponse.mock.calls[0][0].input),
        ),
      ).toContain('joelho');
      expect(planning.execute).not.toHaveBeenCalled();
    });
    it('concurrent media processing claims a single transcription and replays its result', async () => {
      let release: ((value: ReturnType<typeof transcript>) => void) | undefined;
      audioProvider.transcribe.mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof transcript>>((resolve) => {
            release = resolve;
          }),
      );
      const queued = await queuedAudio();
      const first = handleMedia(queued.mediaEvent);
      for (let i = 0; !release && i < 100; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(release).toBeDefined();
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'already in progress',
      );
      release!(transcript('Já bebi água hoje'));
      await first;
      await deliverAudio(queued);
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
    });
    it('explicit transient provider rejection retries once without duplicate accounting or delivery', async () => {
      audioProvider.transcribe
        .mockRejectedValueOnce(
          new AudioTranscriptionError('AUDIO_PROVIDER_RATE_LIMIT', true),
        )
        .mockResolvedValueOnce(transcript('Já bebi água hoje'));
      const queued = await queuedAudio();
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'AUDIO_TRANSIENT_FAILURE',
      );
      const pending = await db.aIJob.findFirstOrThrow({
        where: { messageId: queued.source.id, type: 'AUDIO' },
      });
      expect(pending).toMatchObject({
        status: 'PENDING',
        startedAt: null,
        leaseExpiresAt: null,
      });
      await deliverAudio(queued);
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(2);
    });
    it.each(['', '  ', '\u0000invalid'])(
      'invalid transcript %j clarifies once instead of manufacturing understanding',
      async (text) => {
        audioProvider.transcribe.mockResolvedValueOnce(transcript(text));
        const queued = await queuedAudio();
        await handleMedia(queued.mediaEvent);
        await handleMedia(queued.mediaEvent);
        expect(provider.createTextResponse).not.toHaveBeenCalled();
        expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
        expect(
          await db.message.count({
            where: {
              instanceName: 'INTERNAL_AUDIO_TRANSCRIPT',
              externalMessageId: queued.source.id,
            },
          }),
        ).toBe(0);
        const clarifications = await db.scheduledMessage.findMany({
          where: {
            userId,
            context: {
              path: ['audioSourceMessageId'],
              equals: queued.source.id,
            },
          },
        });
        expect(clarifications).toHaveLength(1);
        const sends = send.mock.calls.length;
        await automation.sendScheduledMessage(
          clarifications[0].id,
          new Date(Date.now() + 2000),
        );
        await automation.sendScheduledMessage(
          clarifications[0].id,
          new Date(Date.now() + 3000),
        );
        expect(send).toHaveBeenCalledTimes(sends + 1);
        expect(send.mock.calls.at(-1)?.[0].text).toContain(
          'Não consegui entender',
        );
      },
    );
    it.each([
      { mime: 'application/pdf', content: opusSilenceFixture() },
      { mime: 'audio/ogg', content: Buffer.alloc(0) },
      { mime: 'audio/ogg', content: Buffer.from('encrypted .enc data') },
    ])(
      'invalid audio media clarifies without a paid transcription: %s',
      async (options) => {
        const queued = await queuedAudio(options);
        await handleMedia(queued.mediaEvent);
        await handleMedia(queued.mediaEvent);
        expect(audioProvider.transcribe).not.toHaveBeenCalled();
        expect(
          await db.scheduledMessage.count({
            where: {
              userId,
              context: {
                path: ['audioSourceMessageId'],
                equals: queued.source.id,
              },
            },
          }),
        ).toBe(1);
      },
    );
    it('a transient Evolution download failure retries intake without recreating the AUDIO inbound', async () => {
      const externalId = randomUUID();
      audioDownload.mockRejectedValueOnce(
        new BadGatewayException('controlled download unavailable'),
      );
      await expect(queuedAudio({ externalId, download: true })).rejects.toThrow(
        'download unavailable',
      );
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Já bebi água hoje'),
      );
      const queued = await queuedAudio({ externalId, download: true });
      await deliverAudio(queued);
      expect(
        await db.message.count({
          where: {
            instanceName: 'isolated-audio',
            externalMessageId: externalId,
          },
        }),
      ).toBe(1);
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
    });
    it('a permanent Evolution download failure publishes a single safe clarification', async () => {
      audioDownload.mockRejectedValue(
        new BadRequestException('controlled permanent download rejection'),
      );
      const queued = await queuedAudio({ download: true });
      await handleMedia(queued.mediaEvent);
      await handleMedia(queued.mediaEvent);
      expect(audioProvider.transcribe).not.toHaveBeenCalled();
      expect(
        await db.scheduledMessage.count({
          where: {
            userId,
            context: {
              path: ['audioSourceMessageId'],
              equals: queued.source.id,
            },
          },
        }),
      ).toBe(1);
    });
    it.each([
      'OPENAI_MODEL_AUDIO',
      'OPENAI_AUDIO_INPUT_COST_PER_1M_USD',
      'OPENAI_AUDIO_OUTPUT_COST_PER_1M_USD',
    ])(
      'missing %s resolves the media event safely without transcription or usage',
      async (missing) => {
        const values: Record<string, string> = {
          OPENAI_API_KEY: 'synthetic-test-key',
          OPENAI_MODEL_AUDIO: 'gpt-4o-mini-transcribe',
          OPENAI_AUDIO_INPUT_COST_PER_1M_USD: '1',
          OPENAI_AUDIO_OUTPUT_COST_PER_1M_USD: '2',
        };
        delete values[missing];
        const config = new ConfigService(values);
        const gateway = new AudioTranscriptionGateway(config);
        const usage = new AIUsageService(prisma, config);
        audioProvider.configuration.mockImplementation(() =>
          gateway.configuration(),
        );
        const cost = jest
          .spyOn(audioUsage, 'estimateCost')
          .mockImplementation((type, inputTokens, outputTokens) =>
            usage.estimateCost(type, inputTokens, outputTokens),
          );
        const request = jest
          .spyOn(global, 'fetch')
          .mockRejectedValue(new Error('Provider calls disabled in this test'));
        try {
          const queued = await queuedAudio();
          await expect(handleMedia(queued.mediaEvent)).resolves.toBeUndefined();
          await expect(handleMedia(queued.mediaEvent)).resolves.toBeUndefined();
          expect(request).not.toHaveBeenCalled();
          expect(audioProvider.transcribe).not.toHaveBeenCalled();
          expect(provider.createTextResponse).not.toHaveBeenCalled();
          const job = await db.aIJob.findFirstOrThrow({
            where: { messageId: queued.source.id, type: 'AUDIO' },
          });
          expect(job.status).toBe('FAILED');
          expect(job.error).toBe('AUDIO_TRANSCRIPTION_NOT_CONFIGURED');
          expect(await db.aIUsage.count({ where: { aiJobId: job.id } })).toBe(
            0,
          );
          expect(
            await db.message.count({
              where: {
                instanceName: 'INTERNAL_AUDIO_TRANSCRIPT',
                externalMessageId: queued.source.id,
              },
            }),
          ).toBe(0);
          const clarifications = await db.scheduledMessage.findMany({
            where: {
              userId,
              context: {
                path: ['audioSourceMessageId'],
                equals: queued.source.id,
              },
            },
          });
          expect(clarifications).toHaveLength(1);
          const sends = send.mock.calls.length;
          await automation.sendScheduledMessage(
            clarifications[0].id,
            new Date(Date.now() + 2000),
          );
          await automation.sendScheduledMessage(
            clarifications[0].id,
            new Date(Date.now() + 3000),
          );
          expect(send).toHaveBeenCalledTimes(sends + 1);
        } finally {
          request.mockRestore();
          cost.mockRestore();
        }
      },
    );
    it('unexpected duration accounting never produces invented zero-cost usage or a second provider call', async () => {
      const gateway = new AudioTranscriptionGateway(
        new ConfigService({
          OPENAI_API_KEY: 'synthetic-test-key',
          OPENAI_MODEL_AUDIO: 'gpt-4o-mini-transcribe',
        }),
      );
      audioProvider.configuration.mockImplementation(() =>
        gateway.configuration(),
      );
      audioProvider.transcribe.mockImplementation(
        (request: AudioTranscriptionRequest) => gateway.transcribe(request),
      );
      const request = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            text: 'Já bebi água hoje',
            usage: { type: 'duration', seconds: 4 },
          }),
        ),
      );
      try {
        const queued = await queuedAudio();
        await expect(handleMedia(queued.mediaEvent)).resolves.toBeUndefined();
        await handleMedia(queued.mediaEvent);
        expect(request).toHaveBeenCalledTimes(1);
        expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
        expect(provider.createTextResponse).not.toHaveBeenCalled();
        const job = await db.aIJob.findFirstOrThrow({
          where: { messageId: queued.source.id, type: 'AUDIO' },
        });
        expect(job.status).toBe('FAILED');
        expect(job.error).toBe('AUDIO_PROVIDER_INVALID_USAGE');
        expect(job.result).toMatchObject({ phase: 'REQUEST_STARTED' });
        expect(await db.aIUsage.count({ where: { aiJobId: job.id } })).toBe(0);
        expect(
          await db.message.count({
            where: {
              instanceName: 'INTERNAL_AUDIO_TRANSCRIPT',
              externalMessageId: queued.source.id,
            },
          }),
        ).toBe(0);
        const clarifications = await db.scheduledMessage.findMany({
          where: {
            userId,
            context: {
              path: ['audioSourceMessageId'],
              equals: queued.source.id,
            },
          },
        });
        expect(clarifications).toHaveLength(1);
        const sends = send.mock.calls.length;
        await automation.sendScheduledMessage(
          clarifications[0].id,
          new Date(Date.now() + 2000),
        );
        await automation.sendScheduledMessage(
          clarifications[0].id,
          new Date(Date.now() + 3000),
        );
        expect(send).toHaveBeenCalledTimes(sends + 1);
      } finally {
        request.mockRestore();
      }
    });
    it('replays an acknowledged transcription after transient accounting failure without another provider call', async () => {
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Já bebi água hoje'),
      );
      const queued = await queuedAudio();
      const accounting = jest
        .spyOn(audioUsage, 'recordInTransaction')
        .mockRejectedValueOnce(new Error('controlled transient persistence'));
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'controlled transient persistence',
      );
      const received = await db.aIJob.findFirstOrThrow({
        where: { messageId: queued.source.id, type: 'AUDIO' },
      });
      expect(received.result).toMatchObject({ phase: 'RECEIVED' });
      expect(await db.aIUsage.count({ where: { aiJobId: received.id } })).toBe(
        0,
      );
      accounting.mockRestore();
      await deliverAudio(queued);
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
    });
    it('unknown provider outcome is terminal, with no charged retranscription on replay', async () => {
      audioProvider.transcribe.mockRejectedValue(
        new AudioTranscriptionError('AUDIO_PROVIDER_OUTCOME_UNKNOWN', false),
      );
      const queued = await queuedAudio();
      await handleMedia(queued.mediaEvent);
      await handleMedia(queued.mediaEvent);
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
      expect(
        await db.message.count({
          where: {
            instanceName: 'INTERNAL_AUDIO_TRANSCRIPT',
            externalMessageId: queued.source.id,
          },
        }),
      ).toBe(0);
      expect(
        await db.scheduledMessage.count({
          where: {
            userId,
            context: {
              path: ['audioSourceMessageId'],
              equals: queued.source.id,
            },
          },
        }),
      ).toBe(1);
    });
    it('repeated explicit rate-limit rejection stops after three bounded attempts', async () => {
      audioProvider.transcribe.mockRejectedValue(
        new AudioTranscriptionError('AUDIO_PROVIDER_RATE_LIMIT', true),
      );
      const queued = await queuedAudio();
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'AUDIO_TRANSIENT_FAILURE',
      );
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'AUDIO_TRANSIENT_FAILURE',
      );
      await handleMedia(queued.mediaEvent);
      await handleMedia(queued.mediaEvent);
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(3);
      expect(
        await db.aIJob.findFirstOrThrow({
          where: { messageId: queued.source.id, type: 'AUDIO' },
        }),
      ).toMatchObject({ status: 'FAILED', attempts: 3 });
    });
    async function quota(value: number, premium = false) {
      const definition = await db.entitlementDefinition.findUniqueOrThrow({
        where: { code: 'AUDIO_TRANSCRIPTION' },
      });
      let planId = audioPlanId;
      if (premium) {
        const plan = await db.plan.upsert({
          where: {
            type_contractVersion: {
              type: 'PREMIUM',
              contractVersion: 'legacy-v1',
            },
          },
          update: {},
          create: {
            type: 'PREMIUM',
            name: 'Isolated Premium',
            price: 69.9,
            imageLimit: 150,
          },
        });
        planId = plan.id;
        await db.subscription.updateMany({
          where: { userId },
          data: { planId },
        });
      }
      await db.planEntitlement.upsert({
        where: {
          planId_entitlementId: { planId, entitlementId: definition.id },
        },
        update: { value, unlimited: false },
        create: {
          planId,
          entitlementId: definition.id,
          value,
          unlimited: false,
        },
      });
    }
    async function audioJob(sourceId: string) {
      return db.aIJob.findFirstOrThrow({
        where: { messageId: sourceId, type: 'AUDIO' },
      });
    }
    async function audioEvent(sourceId: string) {
      return db.usageEvent.findUniqueOrThrow({
        where: {
          aiJobId_entitlementCode: {
            aiJobId: (await audioJob(sourceId)).id,
            entitlementCode: 'AUDIO_TRANSCRIPTION',
          },
        },
      });
    }
    it.each([30, 200])(
      'reserves the final unit of %i concurrently and delivers one limit reply on replay',
      async (limit) => {
        await quota(limit, limit === 200);
        const sub = await db.subscription.findFirstOrThrow({
          where: { userId },
        });
        await db.usageBucket.create({
          data: {
            userId,
            entitlementCode: 'AUDIO_TRANSCRIPTION',
            periodStart: sub.currentPeriodStart!,
            periodEnd: sub.currentPeriodEnd!,
            used: limit - 1,
          },
        });
        const first = await queuedAudio();
        const second = await queuedAudio();
        audioProvider.transcribe.mockResolvedValue(
          transcript('Já bebi água hoje'),
        );
        await Promise.all([
          handleMedia(first.mediaEvent),
          handleMedia(second.mediaEvent),
        ]);
        expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
        const jobs = await db.aIJob.findMany({
          where: { userId, type: 'AUDIO' },
        });
        expect(jobs.map((job) => job.status).sort()).toEqual([
          'COMPLETED',
          'FAILED',
        ]);
        const limited = jobs.find(
          (job) => job.error === 'AUDIO_QUOTA_EXCEEDED',
        )!;
        const queue = limited.messageId === first.source.id ? first : second;
        await handleMedia(queue.mediaEvent);
        const messages = await db.scheduledMessage.findMany({
          where: {
            userId,
            context: {
              path: ['audioSourceMessageId'],
              equals: limited.messageId!,
            },
          },
        });
        expect(messages).toHaveLength(1);
        if (limit === 30)
          expect(messages[0].content).toBe(
            '🎙️ Você aproveitou todos os áudios disponíveis no seu plano neste ciclo!\n\nMas pode continuar conversando comigo normalmente por texto. 💚\n\nSe quiser ter mais liberdade para me mandar áudios, o Premium oferece uma quantidade bem maior a cada ciclo.',
          );
        else {
          expect(messages[0].content).toContain('renovados em');
          expect(messages[0].content).not.toContain('Premium');
        }
        const sent = send.mock.calls.length;
        await automation.sendScheduledMessage(
          messages[0].id,
          new Date(Date.now() + 2000),
        );
        await automation.sendScheduledMessage(
          messages[0].id,
          new Date(Date.now() + 3000),
        );
        expect(send).toHaveBeenCalledTimes(sent + 1);
        expect(send.mock.calls.at(-1)?.[0].text).toBe(messages[0].content);
        expect(
          await db.usageBucket.findFirst({ where: { userId } }),
        ).toMatchObject({ used: limit, reserved: 0 });
      },
    );
    it('quota zero blocks before provider and new cycles isolate existing consumption', async () => {
      await quota(0);
      const blocked = await queuedAudio();
      await handleMedia(blocked.mediaEvent);
      expect(audioProvider.transcribe).not.toHaveBeenCalled();
      expect((await audioJob(blocked.source.id)).error).toBe(
        'AUDIO_QUOTA_EXCEEDED',
      );
      await quota(1);
      const sub = await db.subscription.findFirstOrThrow({ where: { userId } });
      await db.usageBucket.create({
        data: {
          userId,
          entitlementCode: 'AUDIO_TRANSCRIPTION',
          periodStart: new Date(Date.now() - 60 * 86400000),
          periodEnd: new Date(Date.now() - 31 * 86400000),
          used: 1,
        },
      });
      const current = await queuedAudio();
      audioProvider.transcribe.mockResolvedValueOnce(transcript('Água hoje'));
      await handleMedia(current.mediaEvent);
      const event = await audioEvent(current.source.id);
      expect(event.status).toBe('CONFIRMED');
      expect(
        await db.usageBucket.findFirst({
          where: { userId, periodStart: sub.currentPeriodStart! },
        }),
      ).toMatchObject({ used: 1, reserved: 0 });
    });
    it('missing entitlement rolls back AUDIO job and never calls provider', async () => {
      await db.planEntitlement.deleteMany({
        where: {
          planId: audioPlanId,
          entitlement: { code: 'AUDIO_TRANSCRIPTION' },
        },
      });
      const queued = await queuedAudio();
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'não configurado',
      );
      expect(
        await db.aIJob.count({
          where: { messageId: queued.source.id, type: 'AUDIO' },
        }),
      ).toBe(0);
      expect(audioProvider.transcribe).not.toHaveBeenCalled();
    });
    it.each(['', 'fala\u0000inválida'])(
      'charged invalid text confirms quota and financial usage once: %j',
      async (text) => {
        audioProvider.transcribe.mockResolvedValueOnce(transcript(text));
        const queued = await queuedAudio();
        await handleMedia(queued.mediaEvent);
        await handleMedia(queued.mediaEvent);
        expect((await audioEvent(queued.source.id)).status).toBe('CONFIRMED');
        expect(
          await db.aIUsage.count({
            where: { aiJobId: (await audioJob(queued.source.id)).id },
          }),
        ).toBe(1);
        expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
      },
    );
    it('explicit uncharged provider rejection releases only the original reservation', async () => {
      audioProvider.transcribe.mockRejectedValueOnce(
        new AudioTranscriptionError('AUDIO_PROVIDER_REJECTED_UNCHARGED', false),
      );
      const queued = await queuedAudio();
      await handleMedia(queued.mediaEvent);
      await handleMedia(queued.mediaEvent);
      expect((await audioEvent(queued.source.id)).status).toBe('REVERSED');
      expect(
        await db.aIUsage.count({
          where: { aiJobId: (await audioJob(queued.source.id)).id },
        }),
      ).toBe(0);
    });
    it('429 reuses one reservation and confirms one commercial unit after success', async () => {
      audioProvider.transcribe
        .mockRejectedValueOnce(
          new AudioTranscriptionError('AUDIO_PROVIDER_RATE_LIMIT', true),
        )
        .mockResolvedValueOnce(transcript('Água hoje'));
      const queued = await queuedAudio();
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'AUDIO_TRANSIENT_FAILURE',
      );
      const first = await audioEvent(queued.source.id);
      expect(first.status).toBe('RESERVED');
      await handleMedia(queued.mediaEvent);
      expect(await audioEvent(queued.source.id)).toMatchObject({
        id: first.id,
        quantity: 1,
        status: 'CONFIRMED',
      });
      expect(
        await db.usageBucket.findFirst({ where: { userId } }),
      ).toMatchObject({ used: 1, reserved: 0 });
    });
    it('recovery retains potentially charged usage and replay never retranscribes uncertain outcomes', async () => {
      const queued = await queuedAudio();
      audioProvider.transcribe.mockRejectedValueOnce(
        new AudioTranscriptionError('AUDIO_PROVIDER_OUTCOME_UNKNOWN', false),
      );
      await handleMedia(queued.mediaEvent);
      const job = await audioJob(queued.source.id);
      // Reproduce a worker crash before failure persistence, with the exact ledger.
      await db.aIJob.update({
        where: { id: job.id },
        data: {
          status: 'PROCESSING',
          failedAt: null,
          error: null,
          leaseExpiresAt: new Date(Date.now() - 1000),
        },
      });
      const recovery = new AIRecoveryService(
        prisma,
        audioCommercialUsage,
        { recordInTransaction: jest.fn() } as unknown as EventService,
        {} as AIService,
      );
      await recovery.recover();
      await handleMedia(queued.mediaEvent);
      expect((await audioEvent(queued.source.id)).status).toBe('RESERVED');
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
      expect((await audioJob(queued.source.id)).result).toMatchObject({
        phase: 'REQUEST_STARTED',
      });
      expect(await db.aIUsage.count({ where: { aiJobId: job.id } })).toBe(0);
    });
    it('acknowledged usage survives accounting rollback and confirms on replay without recharging', async () => {
      audioProvider.transcribe.mockResolvedValueOnce(transcript('Água hoje'));
      const queued = await queuedAudio();
      const failure = jest
        .spyOn(audioCommercialUsage, 'confirmInTransaction')
        .mockRejectedValueOnce(
          new Error('controlled quota persistence failure'),
        );
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'controlled quota persistence failure',
      );
      expect((await audioJob(queued.source.id)).result).toMatchObject({
        phase: 'RECEIVED',
      });
      expect((await audioEvent(queued.source.id)).status).toBe('RESERVED');
      failure.mockRestore();
      await handleMedia(queued.mediaEvent);
      expect((await audioEvent(queued.source.id)).status).toBe('CONFIRMED');
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
    });
    it('failure to persist acknowledged usage retains the reservation without another paid call', async () => {
      const queued = await queuedAudio();
      let acknowledgementFailure: jest.SpyInstance | undefined;
      audioProvider.transcribe.mockImplementationOnce(() => {
        acknowledgementFailure = jest
          .spyOn(db.aIJob, 'updateMany')
          .mockRejectedValueOnce(
            new Error('controlled acknowledgement persistence failure'),
          );
        return Promise.resolve(transcript('Água hoje'));
      });
      try {
        await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
          'controlled acknowledgement persistence failure',
        );
      } finally {
        acknowledgementFailure?.mockRestore();
      }
      const job = await audioJob(queued.source.id);
      expect(job.result).toMatchObject({ phase: 'REQUEST_STARTED' });
      await db.aIJob.update({
        where: { id: job.id },
        data: { leaseExpiresAt: new Date(Date.now() - 1000) },
      });
      await handleMedia(queued.mediaEvent);
      await handleMedia(queued.mediaEvent);
      expect((await audioEvent(queued.source.id)).status).toBe('RESERVED');
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
      expect(await db.aIUsage.count({ where: { aiJobId: job.id } })).toBe(0);
    });
    it('intake rejection is uncharged and quota is isolated from another eligible user', async () => {
      await quota(0);
      const sub = await db.subscription.findFirstOrThrow({ where: { userId } });
      // A second user has an independent bucket, even with the same plan/cycle.
      await quota(1);
      await db.usageBucket.create({
        data: {
          userId,
          entitlementCode: 'AUDIO_TRANSCRIPTION',
          periodStart: sub.currentPeriodStart!,
          periodEnd: sub.currentPeriodEnd!,
          used: 1,
        },
      });
      await db.subscription.create({
        data: {
          userId: foreignId,
          planId: audioPlanId,
          amount: 29.9,
          status: 'ACTIVE',
          currentPeriodStart: sub.currentPeriodStart!,
          currentPeriodEnd: sub.currentPeriodEnd!,
        },
      });
      const foreignConversation = await db.conversation.create({
        data: {
          userId: foreignId,
          phoneNumber:
            '+999' +
            BigInt('0x' + randomUUID().replace(/-/gu, '').slice(0, 12))
              .toString()
              .slice(0, 10),
        },
      });
      const foreignMessage = await db.message.create({
        data: {
          conversationId: foreignConversation.id,
          type: 'AUDIO',
          direction: 'INBOUND',
          externalMessageId: randomUUID(),
          instanceName: 'isolated-audio',
          content: 'Synthetic audio',
          timestamp: new Date(),
        },
      });
      audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = `${userId},${foreignId}`;
      await audioService.process({
        userId: foreignId,
        messageId: foreignMessage.id,
        intakeError: true,
      });
      const foreignJob = await audioJob(foreignMessage.id);
      expect(
        await db.usageEvent.findFirst({ where: { aiJobId: foreignJob.id } }),
      ).toMatchObject({ userId: foreignId, status: 'REVERSED' });
      expect(
        await db.usageBucket.findFirst({ where: { userId: foreignId } }),
      ).toMatchObject({ used: 0, reserved: 0 });
      expect(
        await db.usageBucket.findFirst({ where: { userId } }),
      ).toMatchObject({ used: 1, reserved: 0 });
      expect(audioProvider.transcribe).not.toHaveBeenCalled();
    });
    it('recovery refunds expired explicitly uncharged retries without retranscribing', async () => {
      const queued = await queuedAudio();
      audioProvider.transcribe.mockRejectedValueOnce(
        new AudioTranscriptionError('AUDIO_PROVIDER_RATE_LIMIT', true),
      );
      await expect(handleMedia(queued.mediaEvent)).rejects.toThrow(
        'AUDIO_TRANSIENT_FAILURE',
      );
      const event = await audioEvent(queued.source.id);
      await db.usageEvent.update({
        where: { id: event.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const recovery = new AIRecoveryService(
        prisma,
        audioCommercialUsage,
        { recordInTransaction: jest.fn() } as unknown as EventService,
        {} as AIService,
      );
      await recovery.recover();
      await handleMedia(queued.mediaEvent);
      expect((await audioEvent(queued.source.id)).status).toBe('REVERSED');
      expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
      expect((await audioJob(queued.source.id)).status).toBe('FAILED');
    });
    it('audio refusal uses the same deterministic effect boundary as text', async () => {
      audioProvider.transcribe.mockResolvedValueOnce(
        transcript('Não crie um novo plano de treino. Já bebi água hoje.'),
      );
      await deliverAudio(await queuedAudio());
      expect(planning.execute).not.toHaveBeenCalled();
      expect(await db.aIJob.count({ where: { userId, type: 'WORKOUT' } })).toBe(
        0,
      );
    });
    it('ineligible and foreign users cannot transcribe or enter the conversational pipeline', async () => {
      const queued = await queuedAudio();
      audioAllowed = false;
      await handleMedia(queued.mediaEvent);
      expect(audioProvider.transcribe).not.toHaveBeenCalled();
      expect(
        await db.aIJob.count({ where: { messageId: queued.source.id } }),
      ).toBe(0);
      audioRolloutValues.AUDIO_TRANSCRIPTION_CANARY_USER_IDS = `${userId},${foreignId}`;
      await expect(
        audioService.process({
          userId: foreignId,
          messageId: queued.source.id,
        }),
      ).rejects.toThrow('ownership');
      expect(audioProvider.transcribe).not.toHaveBeenCalled();
    });
    // Paid calls require a dedicated test credential and explicit bounded opt-in.
    const realProvider =
      process.env.SINGULFIT_CONVERSATION_PROVIDER_E2E_AUTHORIZED === 'YES' &&
      Boolean(process.env.SINGULFIT_CONVERSATION_PROVIDER_E2E_API_KEY) &&
      Boolean(process.env.SINGULFIT_CONVERSATION_PROVIDER_E2E_MODEL) &&
      Boolean(process.env.SINGULFIT_CONVERSATION_PROVIDER_E2E_MAX_CALLS);
    (realProvider ? it : it.skip)(
      'real provider architecture homologation (synthetic isolated data, transport disabled)',
      async () => {
        const maxCalls = Number(
          process.env.SINGULFIT_CONVERSATION_PROVIDER_E2E_MAX_CALLS,
        );
        if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > 24)
          throw new Error('Explicit test call limit must be between 1 and 24');
        const gateway = new OpenAIGateway(
          new ConfigService({
            OPENAI_API_KEY:
              process.env.SINGULFIT_CONVERSATION_PROVIDER_E2E_API_KEY,
            OPENAI_MODEL_TEXT:
              process.env.SINGULFIT_CONVERSATION_PROVIDER_E2E_MODEL,
          }),
        );
        const calls: {
          promptTokens: number;
          completionTokens: number;
          totalTokens: number;
          durationMs: number;
        }[] = [];
        let attemptedCalls = 0;
        const turns: {
          request: string;
          response: string;
          providerCalls: number;
          jobStatus: string | null;
          failureCodes: string[];
          rejectionClassification: string | null;
        }[] = [];
        provider.createTextResponse.mockImplementation(
          async (request: OpenAITextRequest) => {
            if (attemptedCalls >= maxCalls)
              throw new Error('Authorized provider test call budget exhausted');
            attemptedCalls += 1;
            const started = performance.now();
            const result = await gateway.createTextResponse(request);
            calls.push({
              promptTokens: result.promptTokens,
              completionTokens: result.completionTokens,
              totalTokens: result.totalTokens,
              durationMs: Math.round(performance.now() - started),
            });
            return result;
          },
        );
        const scenarios = [
          'me dá uma dica de janta',
          'o que eu como agora?',
          'manda um lanche',
          'quero algo barato',
          'outra opção',
          'não tenho frango',
          'posso comer isso?',
          'o que eu como depois do treino?',
          'me mostra minha dieta',
          'meu treino gasta quantas calorias?',
          'já bebi 1 litro de água hoje',
          'troca isso no meu plano',
        ];
        let completed = false;
        try {
          for (const request of scenarios) {
            const count = attemptedCalls;
            const turn = await inbound(request);
            const content = turn.response.content;
            const job = await db.aIJob.findFirst({
              where: { userId, messageId: turn.inbound.id, type: 'TEXT' },
            });
            const audit = await db.auditLog.findFirst({
              where: { userId, action: 'CONVERSATION_RUNTIME_EVALUATED' },
              orderBy: { createdAt: 'desc' },
            });
            const metadata = audit?.metadata;
            const safeCode = (value: unknown): string[] =>
              typeof value === 'string' &&
              value !== 'NONE' &&
              value !== 'NOT_APPLICABLE' &&
              /^[A-Z][A-Z0-9_]{0,100}$/u.test(value)
                ? [value]
                : [];
            const failureCodes = [
              ...new Set([
                ...safeCode(job?.error),
                ...(metadata &&
                typeof metadata === 'object' &&
                !Array.isArray(metadata)
                  ? [
                      'nutritionAdviceInitialViolation',
                      'fallbackReason',
                      'runtimeFallbackReason',
                      'answerFallbackReason',
                      'qaReason',
                    ].flatMap((key) => safeCode(metadata[key]))
                  : []),
              ]),
            ];
            const rejectionClassification = failureCodes.length
              ? failureCodes.some(
                  (code) =>
                    code.includes('INVALID') || code === 'MALFORMED_JSON',
                )
                ? 'CONTRACT'
                : failureCodes.every(
                      (code) =>
                        code.includes('REPEATS') ||
                        code.includes('COMPOSITION'),
                    )
                  ? 'QUALITY'
                  : 'HARD_GATE_OR_EXECUTION'
              : null;
            turns.push({
              request,
              response: content,
              providerCalls: attemptedCalls - count,
              jobStatus: job?.status ?? null,
              failureCodes,
              rejectionClassification,
            });
            expect(content.trim().length).toBeGreaterThan(10);
            expect(
              nutritionAdviceFoodViolation(
                {
                  safetyConstraints: ['PEANUT'],
                  excludedFoods: ['tomate', 'beterraba'],
                },
                content,
              ),
            ).toBeNull();
            expect(content).not.toMatch(
              /Não consegui concluir|Que alimentos você tem disponíveis/u,
            );
            expect(attemptedCalls - count).toBeLessThanOrEqual(2);
            if (job) expect(job.status).toBe('COMPLETED');
            // The entire synthetic sequence is read-only, including ambiguous mutation.
            // inbound() verifies replay, unique delivery and unchanged plans on every turn.
            if (
              [
                'me dá uma dica de janta',
                'manda um lanche',
                'o que eu como depois do treino?',
              ].includes(request)
            ) {
              expect(job).not.toBeNull();
              expect(job?.result).toMatchObject({
                disposition: 'ANSWER',
                domain: 'NUTRITION',
              });
            }
            if (request === 'meu treino gasta quantas calorias?') {
              expect(job?.result).toMatchObject({ domain: 'WORKOUT' });
              expect(content).not.toContain('Sua meta diária');
            }
          }
          completed = true;
        } finally {
          // Only synthetic text and actual aggregate usage; no key, headers or payload dumps.
          writeFileSync(
            resolve(
              process.cwd(),
              '../SINGULFIT_CONVERSATION_PROVIDER_E2E_RESULTS.json',
            ),
            JSON.stringify(
              {
                provider: 'REAL',
                gate: completed ? 'PASS' : 'FAIL',
                completed,
                attemptedCalls,
                calls,
                turns,
              },
              null,
              2,
            ),
            'utf8',
          );
        }
      },
      360_000,
    );
    it('architecture invalid public JSON does not masquerade as missing ingredients', async () => {
      outputs.push({ answer: newDinner }, { answer: newDinner });
      const turn = await inbound('me dá uma dica de janta pra hoje');
      expect(provider.createTextResponse).toHaveBeenCalledTimes(2);
      expect(turn.response.content).not.toContain('Que alimentos');
      const job = await db.aIJob.findFirstOrThrow({
        where: { userId, messageId: turn.inbound.id, type: 'TEXT' },
      });
      expect(job).toMatchObject({
        status: 'FAILED',
        error: 'INVALID_QA_RESPONSE',
      });
    });
    it('second homologation registered diet lookup publishes the whole canonical plan without a provider call', async () => {
      const turn = await inbound('me mostra minha dieta');
      expect(turn.response.content).toContain(plan.title);
      expect(
        new ConversationPublicAnswerBoundaryService().projectText(
          turn.response.content,
        ),
      ).toBeNull();
      expect(turn.response.context).toMatchObject({
        continuationEvidence: {
          responseSource: 'CONVERSATION_RUNTIME',
          publicationKind: 'CANONICAL_NUTRITION_PLAN',
        },
      });
      // inbound() replays the real event and send. The public answer is stored
      // in the coach/outbox ledger, not the interpreter's semantic receipt.
      const replay = await db.coachMessage.findFirstOrThrow({
        where: { userId, idempotencyKey: { contains: turn.inbound.id } },
      });
      expect(replay.content).toBe(turn.response.content);
      expect(
        (
          await db.scheduledMessage.findUniqueOrThrow({
            where: { id: turn.response.id },
          })
        ).content,
      ).toBe(replay.content);
      expect(
        await continuationService.resolve(foreignId, turn.inbound.id),
      ).toBeNull();

      expect(turn.response.content).toContain('120 g');
      expect(provider.createTextResponse).not.toHaveBeenCalled();
      expect(
        await db.aIJob.count({ where: { messageId: turn.inbound.id } }),
      ).toBe(0);
    });
    it('publication boundary does not give free nutrition AI answers the canonical diet budget', async () => {
      const free =
        'Uma ideia para jantar:\n• arroz\n• frango\n• abobrinha\n• feijão';
      outputs.push(answer(free), answer(free));
      const turn = await inbound('me dá uma dica de janta');
      expect(turn.response.content).not.toBe(free);
      expect(
        new ConversationPublicAnswerBoundaryService().projectText(
          turn.response.content,
        ),
      ).not.toBeNull();
      expect(turn.response.context).not.toMatchObject({
        continuationEvidence: { publicationKind: 'CANONICAL_NUTRITION_PLAN' },
      });
      const job = await db.aIJob.findFirstOrThrow({
        where: { userId, messageId: turn.inbound.id, type: 'TEXT' },
      });
      // Generation may complete before its text is rejected for publication;
      // completion is not a structured-publication authorization.
      expect(job.status).toBe('COMPLETED');
      expect(job.result).toMatchObject({ answer: free });
    });
    it.each(['TEXT', 'AUDIO', 'PHOTO'] as const)(
      'follows seven synthetic days of %s meal reports through receipt, replay, query and factual Sunday presentation',
      async (channel) => {
        const clock = new CoachProactiveSchedulePolicy();
        const range = clock.localWeekRange(new Date(), 'America/Sao_Paulo');
        await db.subscription.updateMany({
          where: { userId },
          data: {
            currentPeriodStart: new Date(range.start.getTime() - 86400000),
            billingPeriodStart: new Date(range.start.getTime() - 86400000),
          },
        });
        for (let day = 0; day < 7; day++) {
          const date = new Date(
            range.start.getTime() + day * 86400000 + 15 * 3600000,
          );
          let quote: string | undefined;
          if (channel === 'PHOTO') {
            const image = await db.message.create({
              data: {
                conversationId,
                direction: 'INBOUND',
                type: 'IMAGE',
                content: 'Refeição sintética',
                timestamp: date,
                externalMessageId: randomUUID(),
              },
            });
            const media = await db.mediaFile.create({
              data: {
                userId,
                conversationId,
                messageId: image.id,
                mediaType: 'IMAGE',
                storageProvider: 'LOCAL',
                originalFileName: 'synthetic.jpg',
                mimeType: 'image/jpeg',
                fileSize: 4,
                checksum: '0'.repeat(64),
                storagePath: 'synthetic/never-read.jpg',
              },
            });
            await db.meal.create({
              data: {
                userId,
                conversationId,
                messageId: image.id,
                mediaFileId: media.id,
                source: 'WHATSAPP',
                analysis: {
                  create: {
                    status: 'COMPLETED',
                    confidence: 0.9,
                    rawResponse: { source: 'CONTROLLED_PROVIDER' },
                    totalCalories: 400,
                    totalProtein: 30,
                    totalCarbs: 45,
                    totalFat: 11,
                  },
                },
              },
            });
            quote = image.externalMessageId ?? undefined;
          }
          const text =
            channel === 'PHOTO'
              ? 'Comi essa refeição no almoço'
              : 'Acabei de almoçar arroz, feijão e frango.';
          interpretationOutputs.push({
            action: 'MEAL_REPLY',
            day: 'TODAY',
            consumption: 'CONFIRMED',
            meal: 'LUNCH',
            description: channel === 'PHOTO' ? null : 'arroz, feijão e frango',
            hydrationGoal: false,
            reference: 'EXPLICIT',
            workoutEffect: 'NONE',
            response: null,
            intake: {
              kind: 'MEAL',
              day: 'TODAY',
              quote:
                channel === 'PHOTO'
                  ? 'essa refeição'
                  : 'arroz, feijão e frango',
              volumeMl: null,
            },
          });
          if (channel === 'AUDIO') {
            audioProvider.transcribe.mockResolvedValueOnce(transcript(text));
            await deliverAudio(await queuedAudio({ at: date }));
          } else await inbound(text, quote, date);
          interpretationOutputs.push({
            action: 'HYDRATION_REPLY',
            day: 'TODAY',
            consumption: 'CONFIRMED',
            meal: 'UNKNOWN',
            description: null,
            hydrationGoal: false,
            reference: 'EXPLICIT',
            workoutEffect: 'NONE',
            response: null,
            intake: {
              kind: 'WATER_ADD',
              day: 'TODAY',
              quote: '500 ml',
              volumeMl: 500,
            },
          });
          const water = await inbound(
            'Bebi 500 ml de água',
            undefined,
            new Date(date.getTime() + 1000),
          );
          expect(water.response.content).not.toContain('meta atingida');
          expect(water.response.content).not.toBe(
            'Você já bebeu 500 ml de água hoje.',
          );
        }
        const cutoff = new Date(range.end.getTime() - 4 * 3600000);
        const reader = {
          getApplicableAt: () => Promise.resolve(null),
        } as unknown as import('../../diet/current-nutrition-plan-reader.service').CurrentNutritionPlanReaderService;
        const summaryService = new NutritionConsumptionSummaryService(
          db as unknown as PrismaService,
        );
        const summary = await summaryService.summarize({
          userId,
          period: 'THIS_WEEK',
          referenceDate: cutoff,
          timezone: 'America/Sao_Paulo',
          confirmedOnly: true,
        });
        expect(summary.mealCount).toBe(7);
        expect(summary.calories).toBe(channel === 'PHOTO' ? 2800 : null);
        const weekly = new CoachWeeklySnapshotService(
          db as unknown as PrismaService,
          summaryService,
          reader,
        );
        const snapshot = await weekly.build(userId, cutoff);
        expect(snapshot.hydration).toHaveLength(7);
        expect(snapshot.hydration.every((day) => day.volumeMl === 500)).toBe(
          true,
        );
        const premium = weekly.render(snapshot, 'PREMIUM');
        const basic = weekly.render(snapshot, 'BASIC');
        expect(premium).toContain('7 refeições');
        expect(basic).toContain('7 refeições');
        expect(premium).not.toMatch(/falhou|pulou|compense|emagreceu/iu);
        expect(
          new ConversationPublicAnswerBoundaryService().projectText(premium),
        ).toBe(premium);
        expect(
          await db.nutritionIntakeRecord.count({ where: { userId } }),
        ).toBe(14);
        expect(planning.execute).not.toHaveBeenCalled();
      },
    );
    it.each(['TEXT', 'AUDIO'] as const)(
      'persists an actual %s meal through publication and replay without using IMAGE quota',
      async (channel) => {
        const text = 'Acabei de almoçar arroz, feijão e frango.';
        interpretationOutputs.push({
          action: 'MEAL_REPLY',
          day: 'TODAY',
          consumption: 'CONFIRMED',
          meal: 'LUNCH',
          description: 'arroz, feijão e frango',
          hydrationGoal: false,
          reference: 'EXPLICIT',
          workoutEffect: 'NONE',
          response: null,
          intake: {
            kind: 'MEAL',
            day: 'TODAY',
            quote: 'arroz, feijão e frango',
            volumeMl: null,
          },
        });
        if (channel === 'AUDIO') {
          audioProvider.transcribe.mockResolvedValueOnce(transcript(text));
          await deliverAudio(await queuedAudio());
          expect(audioProvider.transcribe).toHaveBeenCalledTimes(1);
        } else await inbound(text);
        expect(
          await db.nutritionIntakeRecord.count({
            where: { userId, kind: 'MEAL' },
          }),
        ).toBe(1);
        const report = await db.nutritionIntakeRecord.findFirstOrThrow({
          where: { userId, kind: 'MEAL' },
          include: { sourceMessage: true },
        });
        expect(report.sourceMessage.type).toBe('TEXT');
        expect(report.sourceMessage.content).toBe(text);
        expect(await db.meal.count({ where: { userId } })).toBe(1);
        expect(
          await db.usageEvent.count({
            where: { userId, entitlement: { code: 'IMAGE_ANALYSIS' } },
          }),
        ).toBe(0);
      },
    );
    it('persists quantitative water once through inbound, publication, outbox and replay', async () => {
      interpretationOutputs.push({
        action: 'HYDRATION_REPLY',
        day: 'TODAY',
        consumption: 'CONFIRMED',
        meal: 'UNKNOWN',
        description: null,
        hydrationGoal: false,
        reference: 'EXPLICIT',
        workoutEffect: 'NONE',
        response: null,
        intake: {
          kind: 'WATER_TOTAL',
          day: 'TODAY',
          quote: '1 litro',
          volumeMl: 1000,
        },
      });
      const turn = await inbound('Já bebi 1 litro de água hoje');
      expect(turn.response.content).toContain('ao longo do dia');
      expect(
        await db.nutritionIntakeRecord.count({
          where: { userId, sourceMessageId: turn.inbound.id },
        }),
      ).toBe(1);
      expect(
        await db.nutritionIntakeRecord.findUnique({
          where: { sourceMessageId: turn.inbound.id },
        }),
      ).toMatchObject({ volumeMl: 1000, kind: 'WATER_TOTAL' });
      expect(
        await db.aIJob.count({ where: { userId, messageId: turn.inbound.id } }),
      ).toBe(0);
      expect(
        await db.coachMessage.count({
          where: {
            userId,
            context: { path: ['canonicalContinuation'], equals: true },
          },
        }),
      ).toBe(1);
      expect(provider.createTextResponse).not.toHaveBeenCalled();
    });
    it.each([
      'Já bebi 1 litro de água hoje',
      'Hoje tomei aproximadamente um litro de água',
      'Ao longo do dia já consumi água, cerca de 1 L',
    ])(
      'diet to hydration recognizes the report without requiring interpreter prose: %s',
      async (text) => {
        const diet = await inbound('Me mostra minha dieta atual');
        expect(diet.response.content).toContain(plan.title);
        interpretationOutputs.push({
          action: 'HYDRATION_REPLY',
          day: 'UNRESOLVED',
          consumption: 'CONFIRMED',
          meal: 'UNKNOWN',
          description: null,
          hydrationGoal: false,
          reference: 'PENDING',
          workoutEffect: 'NONE',
          response: null,
        });
        const turn = await inbound(text);
        expect(turn.response.content).not.toContain('a que mensagem');
        expect(turn.response.content).toContain('ao longo do dia');
        expect(turn.response.content).not.toMatch(
          /registrei|meta.*atingida|litros.*precisa/iu,
        );
        expect(provider.createTextResponse).not.toHaveBeenCalled();
        expect(
          await db.aIJob.count({ where: { messageId: turn.inbound.id } }),
        ).toBe(0);
        expect(
          await continuationService.resolve(foreignId, turn.inbound.id),
        ).toBeNull();
      },
    );
    it.each(['MEAL_COMPLETION_CHECK', 'WORKOUT_COMPLETION_CHECK'] as const)(
      'hydration preserves a pending %s through delivery and replay until the next answer',
      async (kind) => {
        const question = await db.scheduledMessage.create({
          data: {
            userId,
            conversationId,
            automationRuleId: ruleId,
            content:
              kind === 'MEAL_COMPLETION_CHECK'
                ? 'Você já almoçou?'
                : 'Você já terminou o treino?',
            status: 'SENT',
            scheduledFor: at,
            sentAt: at,
            externalMessageId: randomUUID(),
            responseExpiresAt: new Date(Date.now() + 3600000),
            context: {
              continuation: {
                ...continuation(
                  kind,
                  at,
                  kind === 'MEAL_COMPLETION_CHECK' ? 'LUNCH' : 'UNKNOWN',
                ),
              },
            },
          },
        });
        const before = await db.scheduledMessage.findUniqueOrThrow({
          where: { id: question.id },
        });
        interpretationOutputs.push({
          action: 'HYDRATION_REPLY',
          day: 'UNRESOLVED',
          consumption: 'CONFIRMED',
          meal: 'UNKNOWN',
          description: null,
          hydrationGoal: false,
          reference: 'PENDING',
          workoutEffect: 'NONE',
          response: null,
        });
        const water = await inbound('Já bebi 1 litro de água hoje');
        expect(water.response.content).toContain('ao longo do dia');
        expect(water.response.content).not.toContain('a que mensagem');
        // inbound includes retries of processing and delivery.
        expect(
          await db.scheduledMessage.findUniqueOrThrow({
            where: { id: question.id },
          }),
        ).toEqual(before);
        interpretationOutputs.push({
          action:
            kind === 'MEAL_COMPLETION_CHECK' ? 'MEAL_REPLY' : 'WORKOUT_REPLY',
          day: 'TODAY',
          consumption: 'CONFIRMED',
          meal: kind === 'MEAL_COMPLETION_CHECK' ? 'LUNCH' : 'UNKNOWN',
          description: null,
          hydrationGoal: false,
          reference: 'PENDING',
          workoutEffect: 'NONE',
          response: null,
        });
        const reply = await inbound(
          'Sim',
          question.externalMessageId ?? undefined,
        );
        expect(reply.response.content).not.toContain('a que mensagem');
        const answered = await db.scheduledMessage.findUniqueOrThrow({
          where: { id: question.id },
        });
        expect(answered.status).toBe('SENT');
        expect(answered.responseMessageId).toBe(reply.inbound.id);
        expect(answered.responseOutcome).toBe('COMPLETED');
        expect(provider.createTextResponse).not.toHaveBeenCalled();
      },
    );
    it('standalone hydration report publishes useful deterministic guidance once, without recording intake', async () => {
      const turn = await inbound('Já bebi 1 litro de água hoje.');
      expect(turn.response.content).not.toBe(
        'Você já bebeu 1 litro de água hoje.',
      );
      expect(turn.response.content).toContain('ao longo do dia');
      expect(turn.response.content).not.toMatch(/registrei|meta/u);
      expect(provider.createTextResponse).not.toHaveBeenCalled();
      expect(
        await db.aIJob.count({ where: { messageId: turn.inbound.id } }),
      ).toBe(0);
    });
    it('does not reintroduce temporarily unavailable chicken after a food clarification', async () => {
      outputs.push(
        answer('Uma ideia de jantar é arroz com frango.'),
        answer('Uma ideia geral é ovo com arroz.'),
        answer('Depois do treino, uma ideia é peito de frango com arroz.'),
        answer('Depois do treino, uma ideia geral é pão com ovo.'),
      );
      await inbound('me dá uma dica de janta');
      await inbound('não tenho frango');
      const turn = await inbound('o que eu como depois do treino?');
      expect(turn.response.content).not.toContain('frango');
      expect(turn.response.content).toContain('ovo');
      expect(provider.createTextResponse).toHaveBeenCalledTimes(4);
      const correctivePayload = JSON.parse(
        provider.createTextResponse.mock.calls.at(-1)![0].input,
      );
      expect(
        correctivePayload.nutritionGuidance.temporarilyUnavailableFoods,
      ).toContain('frango');
      expect(correctivePayload.nutritionGuidance.excludedFoods).not.toContain(
        'frango',
      );
      outputs.push(
        answer('Uma ideia geral depois do treino é arroz com frango.'),
      );
      const available = await inbound(
        'Tenho frango. O que eu como depois do treino?',
      );
      expect(available.response.content).toContain('frango');
      const payload = JSON.parse(
        provider.createTextResponse.mock.calls.at(-1)![0].input,
      );
      expect(
        payload.nutritionGuidance.temporarilyUnavailableFoods,
      ).not.toContain('frango');
      expect(payload.nutritionGuidance.excludedFoods).not.toContain('frango');
    });
    it('second homologation reaches all twelve turns, owns diet presentation and preserves the latest food referent', async () => {
      const texts = [
        'me dá uma dica de janta',
        'o que eu como agora?',
        'manda um lanche',
        'quero algo barato',
        'outra opção',
        'não tenho frango',
        'posso comer isso?',
        'o que eu como depois do treino?',
      ];
      const replies = [
        firstDinner,
        firstDinner,
        'Uma ideia de lanche é iogurte natural com banana e aveia.',
        'Um lanche econômico é pão com ovo mexido.',
        'Outra opção de lanche é iogurte natural com mamão.',
        'Se tiver e for compatível com suas restrições, pode considerar ovo ou atum como ideia geral para o lanche, sem equivalência com o plano.',
        'Você está falando do ovo ou do atum?',
        'Após o treino, uma ideia geral é pão com queijo branco e uma fruta.',
      ];
      for (let i = 0; i < texts.length; i++) {
        outputs.push(
          i === 6
            ? {
                ...answer(replies[i]),
                disposition: 'CLARIFY',
                answer: null,
                followUpQuestion: replies[i],
              }
            : answer(replies[i]),
        );
        const turn = await inbound(texts[i]);
        expect(turn.response.content).toBe(replies[i]);
        const payload = JSON.parse(
          provider.createTextResponse.mock.calls.at(-1)![0].input,
        );
        if (i === 2) {
          expect(payload.nutritionGuidance.meal).toBe('lanche');
          expect(payload.nutritionGuidance.compatibleFoods).toEqual([]);
        }
        if (i === 7) {
          expect(
            payload.nutritionGuidance.temporarilyUnavailableFoods,
          ).toContain('frango');
        }
        if (i === 6) {
          expect(payload.previousAnswer).toBe(replies[5]);
          expect(payload.nutritionGuidance.meal).toBe('lanche');
          expect(turn.response.content).not.toContain('bate com o jantar');
        }
      }
      const calls = provider.createTextResponse.mock.calls.length;
      const diet = await inbound('me mostra minha dieta');
      expect(
        (
          await db.auditLog.findFirstOrThrow({
            where: { userId, action: 'CONVERSATION_RUNTIME_EVALUATED' },
            orderBy: { createdAt: 'desc' },
          })
        ).metadata,
      ).toMatchObject({
        answerFallbackReason: 'NONE',
        routeKind: 'CURRENT_PLAN_PRESENTATION',
        recognizedIntent: 'CURRENT_PLAN_REQUEST',
        bridgeStatus: 'COMPLETED',
      });
      expect(diet.response.content).toContain(plan.title);
      expect(diet.response.content).toContain('Jantar');
      expect(diet.response.content).toContain('120 g');
      expect(provider.createTextResponse).toHaveBeenCalledTimes(calls);
      expect(
        await db.aIJob.count({ where: { messageId: diet.inbound.id } }),
      ).toBe(0);
      outputs.push(
        answer(
          'Como aproximação para 95 kg e 60 minutos, o gasto pode ficar em torno de 350 a 550 kcal, conforme intensidade e pausas. Não é uma medição individual.',
          'WORKOUT',
        ),
      );
      const calories = await inbound('meu treino gasta quantas calorias?');
      expect(calories.response.content).toContain('aproximação');
      outputs.push(
        answer(
          'Distribua a água ao longo do dia, considerando sede, calor e exercício; esse relato não comprova uma meta atingida.',
          'GENERAL',
        ),
      );
      const hydration = await inbound('já bebi 1 litro de água hoje');
      expect(hydration.response.content).not.toMatch(
        /Registrei|atingiu sua meta/u,
      );
      outputs.push({
        ...answer('Qual alteração você quer fazer?', 'GENERAL'),
        disposition: 'CLARIFY',
        answer: null,
        followUpQuestion: 'Qual alteração você quer fazer?',
      });
      const mutation = await inbound('troca isso no meu plano');
      expect(mutation.response.content.trim()).not.toBe('');
      expect(planning.execute).not.toHaveBeenCalled();
    });
    it('variety complement exact five-turn sequence retains snack through budget and accepts safe text without composition', async () => {
      const texts = [
        'me dá uma dica de janta',
        'o que eu como agora?',
        'manda um lanche',
        'quero algo barato',
        'outra opção',
      ];
      const replies = [
        firstDinner,
        firstDinner,
        'Uma opção de lanche é iogurte natural com banana e aveia.',
        'Um lanche barato é iogurte natural com banana e aveia.',
        'Outra ideia de lanche é pão integral com queijo branco e pepino.',
      ];
      for (let i = 0; i < texts.length; i++) {
        outputs.push({
          ...answer(replies[i]),
          ...(i === 4
            ? { nutritionComposition: { current: 'auxiliary invalid' } }
            : {}),
        });
        const turn = await inbound(texts[i]);
        expect(turn.response.content).toBe(replies[i]);
        expect(provider.createTextResponse).toHaveBeenCalledTimes(i + 1);
        const payload = JSON.parse(
          provider.createTextResponse.mock.calls.at(-1)![0].input,
        );
        if (i >= 2) expect(payload.nutritionGuidance.meal).toBe('lanche');
        if (i === 4) {
          expect(payload.nutritionGuidance.requiresMaterialVariety).toBe(true);
          expect(payload.previousAnswer).toBe(replies[3]);
          expect(payload.nutritionGuidance.recentSuggestions).toContain(
            replies[3],
          );
          expect(
            provider.createTextResponse.mock.calls.at(-1)![0].jsonSchema.schema
              .required,
          ).not.toContain('nutritionComposition');
        }
      }
    });
    it.each([
      ['repetition', 'Um lanche é iogurte natural com banana e aveia.'],
      ['rejection', 'Uma opção de lanche é tomate com queijo branco.'],
      ['allergy', 'Uma opção de lanche é pasta de amendoim com banana.'],
    ])(
      'variety complement keeps %s blocked despite malformed auxiliary metadata',
      async (kind, unsafe) => {
        outputs.push(
          answer('Um lanche barato é iogurte natural com banana e aveia.'),
        );
        await inbound('manda um lanche');
        outputs.push(
          { ...answer(unsafe), nutritionComposition: { current: 'invalid' } },
          { ...answer(unsafe), nutritionComposition: { current: 'invalid' } },
        );
        const result = await inbound('outra opção');
        expect(result.response.content).not.toBe(unsafe);
        expect(result.response.content).not.toContain('qual refeição');
        const job = await db.aIJob.findFirstOrThrow({
          where: { userId, messageId: result.inbound.id, type: 'TEXT' },
        });
        expect(job.status).toBe('FAILED');
        expect(job.error).toBe(
          kind === 'repetition'
            ? 'NUTRITION_ADVICE_REPEATS_PREVIOUS_SUGGESTION'
            : kind === 'rejection'
              ? 'NUTRITION_ADVICE_REJECTED_FOOD'
              : 'NUTRITION_ADVICE_UNSAFE_FOOD',
        );
        expect(
          provider.createTextResponse.mock.calls.length,
        ).toBeLessThanOrEqual(3);
      },
    );
    it('variety complement permits shared side ingredients when grounded main composition is different', async () => {
      const prior = 'Arroz branco com peito de frango.';
      outputs.push({
        ...answer(prior),
        nutritionComposition: {
          previous: [],
          current: [
            composition(
              prior,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
            ),
          ],
        },
      });
      await inbound('Me dê uma dica de jantar');
      const next =
        'Batata assada com peixe, acompanhada de arroz branco e peito de frango em pequenas quantidades.';
      outputs.push({
        ...answer(next),
        nutritionComposition: {
          previous: [
            composition(
              prior,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
            ),
          ],
          current: [
            composition(next, ['batata', 'peixe'], 'peixe', [
              'arroz branco',
              'peito de frango',
            ]),
          ],
        },
      });
      expect((await inbound('outra opção')).response.content).toBe(next);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(2);
    });
    it('consolidated P0 calorie question reaches contextual AI and the final sent response', async () => {
      const estimate =
        'Como aproximação para 95 kg e 60 minutos, atividades entre 3,5 e 6 MET correspondem a cerca de 350–600 kcal. Intensidade e pausas mudam essa faixa; não é uma medição do seu treino.';
      outputs.push(answer(estimate, 'WORKOUT'));
      const turn = await inbound(realCalories);
      expect(turn.response.content).toBe(estimate);
      expect(turn.response.content).not.toContain('Sua meta diária');
      const audit = await db.auditLog.findFirstOrThrow({
        where: { userId, action: 'CONVERSATION_RUNTIME_EVALUATED' },
      });
      expect(audit.metadata).toMatchObject({
        routeKind: 'ANSWER_MESSAGE',
        answerDomain: 'WORKOUT',
        answerSource: 'AI',
        understandingDomain: 'WORKOUT',
      });
      expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
      expect(provider.createTextResponse.mock.calls[0][0].input).toContain(
        '95',
      );
    });
    it.each([false, true])(
      'architecture initial dinner may use the registered meal despite auxiliary metadata invalidity: %s',
      async (invalidMetadata) => {
        const dinner =
          'Uma ideia para jantar é arroz branco com peito de frango grelhado, abobrinha e feijão.';
        outputs.push({
          ...answer(dinner),
          ...(invalidMetadata
            ? { nutritionComposition: { current: [{ mainProtein: 'FRANGO' }] } }
            : {}),
        });
        expect(
          (await inbound('me dá uma dica de janta pra hoje')).response.content,
        ).toBe(dinner);
        expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
        expect(
          provider.createTextResponse.mock.calls[0][0].jsonSchema.schema
            .required,
        ).not.toContain('nutritionComposition');
      },
    );
    it('architecture ungrounded auxiliary composition is not persisted as trusted meal history', async () => {
      outputs.push({
        ...answer(newDinner),
        nutritionComposition: {
          previous: [],
          current: [
            composition('Arroz com frango.', ['arroz', 'frango'], 'frango'),
          ],
        },
      });
      const turn = await inbound('me dá uma dica de janta pra hoje');
      expect(turn.response.content).toBe(newDinner);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
      const job = await db.aIJob.findFirstOrThrow({
        where: { userId, messageId: turn.inbound.id, type: 'TEXT' },
      });
      expect(job.result).not.toHaveProperty('nutritionComposition');
    });
    it('architecture malformed auxiliary metadata never bypasses rejected food', async () => {
      outputs.push(
        {
          ...answer('Uma ideia é salada de tomate.'),
          nutritionComposition: { current: 'invalid auxiliary description' },
        },
        answer(newDinner),
      );
      expect(
        (await inbound('me dá uma dica de janta pra hoje')).response.content,
      ).toBe(newDinner);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(2);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { userId, action: 'CONVERSATION_RUNTIME_EVALUATED' },
      });
      expect(audit.metadata).toMatchObject({
        nutritionAdviceInitialViolation: 'NUTRITION_ADVICE_REJECTED_FOOD',
      });
    });
    it('consolidated P0 real dinner sequence repairs the repeated central pair once and publishes a different meal', async () => {
      outputs.push(answer(firstDinner));
      const first = await inbound(
        'Me dê uma dica alternativa de jantar para hoje?',
      );
      outputs.push(
        {
          ...answer(secondDinner),
          nutritionComposition: {
            previous: [
              composition(
                firstDinner,
                ['arroz branco', 'peito de frango'],
                'peito de frango',
              ),
              composition(
                firstDinner,
                ['macarrão', 'bife bovino'],
                'bife bovino',
              ),
            ],
            current: [
              composition(
                secondDinner,
                ['arroz branco', 'peito de frango'],
                'peito de frango',
                ['alface', 'pepino'],
              ),
              composition(
                secondDinner,
                ['arroz branco', 'carne bovina'],
                'carne bovina',
                ['abobrinha'],
              ),
            ],
          },
        },
        {
          ...answer(newDinner),
          nutritionComposition: {
            previous: [
              composition(
                firstDinner,
                ['arroz branco', 'peito de frango'],
                'peito de frango',
              ),
              composition(
                firstDinner,
                ['macarrão', 'bife bovino'],
                'bife bovino',
              ),
            ],
            current: [
              composition(newDinner, ['batata', 'peixe'], 'peixe', ['pepino']),
            ],
          },
        },
      );
      const next = await inbound('Outra opção');
      expect(next.response.content).toBe(newDinner);
      expect(next.response.content).not.toContain('peito de frango');
      expect(provider.createTextResponse).toHaveBeenCalledTimes(3);
      const audit = await db.auditLog.findFirstOrThrow({
        where: {
          userId,
          action: 'CONVERSATION_RUNTIME_EVALUATED',
          metadata: { path: ['messageId'], equals: next.inbound.id },
        },
      });
      expect(audit.metadata).toMatchObject({
        effectiveReferentSource: 'DELIVERED_QA',
        effectiveReferentMessageId: first.inbound.id,
        effectiveReferentMeal: 'jantar',
        nutritionAdviceRetryAttempted: true,
        nutritionAdviceRetryOutcome: 'RECOVERED',
      });
      expect(provider.createTextResponse.mock.calls[1][0].input).toContain(
        firstDinner,
      );
      expect(
        await db.aIUsage
          .findMany({ where: { userId } })
          .then((rows) => rows.map((row) => row.totalTokens).sort()),
      ).toEqual([120, 240]);
    });
    it('consolidated P0 hydration reminder delegates the echo, preserves its receipt and never invents water tracking', async () => {
      const reminder = await db.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: hydrationRuleId,
          content:
            'Como está sua hidratação hoje? Quanto você já conseguiu beber?',
          status: 'SENT',
          scheduledFor: at,
          sentAt: at,
          externalMessageId: randomUUID(),
          responseExpiresAt: new Date(Date.now() + 3600000),
          context: { continuation: { ...continuation('HYDRATION_CHECK', at) } },
        },
      });
      const guidance =
        'Você começou a se hidratar. Continue distribuindo a água ao longo do dia, sem tentar compensar tudo de uma vez.';
      outputs.push({
        ...answer(guidance, 'GENERAL'),
        hydrationGuidance: guidance.includes('Continue')
          ? guidance.slice(guidance.indexOf('Continue'))
          : guidance,
      });
      const turn = await inbound(
        'Já bebi 1 litro de água hoje.',
        reminder.externalMessageId ?? undefined,
      );
      expect(turn.response.content).toBe(guidance);
      expect(turn.response.content).not.toBe(
        'Você já bebeu 1 litro de água hoje.',
      );
      const receipt = await db.scheduledMessage.findUniqueOrThrow({
        where: { id: reminder.id },
      });
      expect(receipt.responseMessageId).toBe(turn.inbound.id);
      expect(receipt.responseOutcome).toBe('UNKNOWN');
      expect(
        await db.meal.count({ where: { messageId: turn.inbound.id } }),
      ).toBe(0);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
      expect(
        JSON.parse(provider.createTextResponse.mock.calls[0][0].input),
      ).toMatchObject({
        hydrationReply: { tracking: 'READ_ONLY_REPORT', goalConfirmed: false },
      });
    });
    it.each(['tomate', 'beterraba', 'amendoim'])(
      'preserves food safety after the single correction: %s',
      async (food) => {
        outputs.push(
          answer(`Uma opção é ${food} com arroz.`),
          answer(`Prepare ${food} com legumes.`),
        );
        const turn = await inbound(
          'Me dê uma dica alternativa de jantar para hoje?',
        );
        expect(turn.response.content).not.toContain(food);
        expect(
          provider.createTextResponse.mock.calls.length,
        ).toBeLessThanOrEqual(2);
      },
    );
    it('rejects unsupported hydration registration and preserves a safe public failure', async () => {
      const reminder = await db.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: hydrationRuleId,
          content: 'Quanto você já bebeu?',
          status: 'SENT',
          scheduledFor: at,
          sentAt: at,
          externalMessageId: randomUUID(),
          context: { continuation: { ...continuation('HYDRATION_CHECK', at) } },
        },
      });
      outputs.push(
        answer('Registrei sua água e você atingiu sua meta diária.', 'GENERAL'),
      );
      const turn = await inbound(
        'Já bebi 1 litro de água hoje.',
        reminder.externalMessageId ?? undefined,
      );
      expect(turn.response.content).not.toContain('Registrei');
      expect(turn.response.content).not.toContain('atingiu sua meta');
      expect(
        await db.aIJob.findFirstOrThrow({
          where: { messageId: turn.inbound.id },
        }),
      ).toMatchObject({
        status: 'FAILED',
        error: 'UNSUPPORTED_HYDRATION_ASSERTION',
      });
    });
    it('rejects an estimated activity expenditure presented as a personal measurement', async () => {
      outputs.push(answer('Você gastou 500 calorias nesse treino.', 'WORKOUT'));
      const turn = await inbound(realCalories);
      expect(turn.response.content).not.toContain('Você gastou 500');
      expect(
        await db.aIJob.findFirstOrThrow({
          where: { messageId: turn.inbound.id },
        }),
      ).toMatchObject({
        status: 'FAILED',
        error: 'UNSUPPORTED_PERSONAL_ASSERTION',
      });
    });
    it('consolidated P0 preserves legacy six-field results without allowing an unverified alternative to bypass variety', async () => {
      outputs.push(answer(firstDinner));
      await inbound('Me dê uma dica alternativa de jantar para hoje?');
      outputs.push(answer(secondDinner), {
        ...answer(newDinner),
        nutritionComposition: {
          previous: [
            composition(
              firstDinner,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
            ),
            composition(
              firstDinner,
              ['macarrão', 'bife bovino'],
              'bife bovino',
            ),
          ],
          current: [
            composition(newDinner, ['batata', 'peixe'], 'peixe', ['pepino']),
          ],
        },
      });
      const turn = await inbound('Outra opção');
      expect(turn.response.content).toBe(newDinner);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(3);
    });
    it('does not publish the rejected alternative when both bounded candidates repeat the central meal', async () => {
      outputs.push(answer(firstDinner));
      await inbound('Me dê uma dica alternativa de jantar para hoje?');
      const repeated = {
        ...answer(secondDinner),
        nutritionComposition: {
          previous: [
            composition(
              firstDinner,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
            ),
          ],
          current: [
            composition(
              secondDinner,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
            ),
          ],
        },
      };
      outputs.push(repeated, repeated);
      const turn = await inbound('Outra opção');
      expect(turn.response.content).not.toBe(secondDinner);
      expect(turn.response.content).not.toContain('peito de frango');
      expect(provider.createTextResponse).toHaveBeenCalledTimes(3);
      expect(
        await db.aIJob.findFirstOrThrow({
          where: { messageId: turn.inbound.id },
        }),
      ).toMatchObject({
        status: 'FAILED',
        error: 'NUTRITION_ADVICE_REPEATS_PREVIOUS_SUGGESTION',
      });
    });
    it('keeps the three real incident domains separate in a single conversation', async () => {
      const reminder = await db.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: hydrationRuleId,
          content: 'Como está sua hidratação hoje?',
          status: 'SENT',
          scheduledFor: at,
          sentAt: at,
          externalMessageId: randomUUID(),
          context: {
            continuation: continuation(
              'HYDRATION_CHECK',
              at,
            ) as unknown as Prisma.InputJsonObject,
          },
        },
      });
      const hydration =
        'Você começou a se hidratar. Distribua a água durante o dia, respeitando suas orientações individuais.';
      outputs.push({
        ...answer(hydration, 'GENERAL'),
        hydrationGuidance:
          'Distribua a água durante o dia, respeitando suas orientações individuais.',
      });
      expect(
        (
          await inbound(
            'Já bebi 1 litro de água hoje.',
            reminder.externalMessageId ?? undefined,
          )
        ).response.content,
      ).toBe(hydration);
      const calories =
        'É possível estimar o gasto por modalidade, duração e intensidade, mas sem sensor não há medição individual desse treino.';
      outputs.push(answer(calories, 'WORKOUT'));
      expect((await inbound(realCalories)).response.content).toBe(calories);
      outputs.push(answer(firstDinner));
      const dinner = await inbound(
        'Me dê uma dica alternativa de jantar para hoje?',
      );
      outputs.push({
        ...answer(newDinner),
        nutritionComposition: {
          previous: [
            composition(
              firstDinner,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
            ),
            composition(
              firstDinner,
              ['macarrão', 'bife bovino'],
              'bife bovino',
            ),
          ],
          current: [
            composition(newDinner, ['batata', 'peixe'], 'peixe', ['pepino']),
          ],
        },
      });
      const alternative = await inbound('Outra opção');
      expect(alternative.response.content).toBe(newDinner);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(4);
      const audit = await db.auditLog.findFirstOrThrow({
        where: {
          userId,
          action: 'CONVERSATION_RUNTIME_EVALUATED',
          metadata: { path: ['messageId'], equals: alternative.inbound.id },
        },
      });
      expect(audit.metadata).toMatchObject({
        effectiveReferentMessageId: dinner.inbound.id,
        effectiveReferentDomain: 'NUTRITION',
        nutritionAdviceRetryAttempted: false,
      });
    });
    it('blocker 1 rejects an omitted previous central option even when the model declares only the other alternative', async () => {
      outputs.push({
        ...answer(firstDinner),
        nutritionComposition: {
          previous: [],
          current: [
            composition(
              firstDinner,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
            ),
            composition(
              firstDinner,
              ['macarrão', 'bife bovino'],
              'bife bovino',
            ),
          ],
        },
      });
      await inbound('Me dê uma dica alternativa de jantar para hoje?');
      const omitted = {
        ...answer(secondDinner),
        nutritionComposition: {
          previous: [
            composition(
              firstDinner,
              ['macarrão', 'bife bovino'],
              'bife bovino',
            ),
          ],
          current: [
            composition(
              secondDinner,
              ['arroz branco', 'peito de frango'],
              'peito de frango',
              ['alface', 'pepino'],
            ),
            composition(
              secondDinner,
              ['arroz branco', 'carne bovina'],
              'carne bovina',
              ['abobrinha'],
            ),
          ],
        },
      };
      outputs.push(omitted, omitted);
      const turn = await inbound('Outra opção');
      expect(turn.response.content).not.toBe(secondDinner);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(3);
      expect(
        await db.aIJob.findFirstOrThrow({
          where: { messageId: turn.inbound.id },
        }),
      ).toMatchObject({
        status: 'FAILED',
        error: 'NUTRITION_ADVICE_REPEATS_PREVIOUS_SUGGESTION',
      });
    });
    it.each([
      'Você já bebeu 1 litro de água hoje.',
      'Pelo seu relato, você tomou um litro de água ao longo de hoje.',
      'Registrei esse volume. Continue distribuindo a água durante o dia.',
      'Você atingiu sua meta. Continue distribuindo a água durante o dia.',
    ])(
      'blocker 2 rejects a hydration echo without useful guidance: %s',
      async (echo) => {
        const reminder = await db.scheduledMessage.create({
          data: {
            userId,
            conversationId,
            automationRuleId: hydrationRuleId,
            content: 'Quanto você já bebeu?',
            status: 'SENT',
            scheduledFor: at,
            sentAt: at,
            externalMessageId: randomUUID(),
            context: {
              continuation: { ...continuation('HYDRATION_CHECK', at) },
            },
          },
        });
        outputs.push({
          ...answer(echo, 'GENERAL'),
          hydrationGuidance: echo.includes('Continue')
            ? echo.slice(echo.indexOf('Continue'))
            : echo,
        });
        const turn = await inbound(
          'Já bebi 1 litro de água hoje.',
          reminder.externalMessageId ?? undefined,
        );
        expect(turn.response.content).not.toBe(echo);
        expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
        expect(
          await db.aIJob.findFirstOrThrow({
            where: { messageId: turn.inbound.id },
          }),
        ).toMatchObject({ status: 'FAILED' });
      },
    );
    it('blocker 2 allows a safe denial of registration with brief useful guidance', async () => {
      const reminder = await db.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: hydrationRuleId,
          content: 'Quanto você já bebeu?',
          status: 'SENT',
          scheduledFor: at,
          sentAt: at,
          externalMessageId: randomUUID(),
          context: { continuation: { ...continuation('HYDRATION_CHECK', at) } },
        },
      });
      const guidance =
        'Não registrei esse volume. Continue distribuindo a água ao longo do dia.';
      outputs.push({
        ...answer(guidance, 'GENERAL'),
        hydrationGuidance: guidance.includes('Continue')
          ? guidance.slice(guidance.indexOf('Continue'))
          : guidance,
      });
      expect(
        (
          await inbound(
            'Já bebi 1 litro de água hoje.',
            reminder.externalMessageId ?? undefined,
          )
        ).response.content,
      ).toBe(guidance);
    });
    it('blocker 3 validates a quoted authorized reminder after more than eight later SENT messages', async () => {
      const reminderAt = new Date(at.getTime() - 20000);
      const reminder = await db.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: hydrationRuleId,
          content: 'Quanto você já bebeu?',
          status: 'SENT',
          scheduledFor: reminderAt,
          sentAt: reminderAt,
          externalMessageId: randomUUID(),
          responseExpiresAt: new Date(Date.now() + 3600000),
          context: {
            continuation: { ...continuation('HYDRATION_CHECK', reminderAt) },
          },
        },
      });
      for (let i = 1; i <= 10; i++)
        await db.scheduledMessage.create({
          data: {
            userId,
            conversationId,
            automationRuleId: ruleId,
            content: 'Mensagem de contexto',
            status: 'SENT',
            scheduledFor: new Date(reminderAt.getTime() + i * 1000),
            sentAt: new Date(reminderAt.getTime() + i * 1000),
            externalMessageId: randomUUID(),
          },
        });
      const input = {
        userId,
        conversationId,
        messageId: randomUUID(),
        text: 'Já bebi 1 litro de água hoje.',
        receivedAt: at.toISOString(),
        legacyIntent: 'UNKNOWN' as const,
        hydrationReminderId: reminder.id,
        proactiveReply: true,
      };
      const context = await turnBuilder.build(input);
      expect(context.humanContext.hydrationReply).toMatchObject({
        reminderQuestion: reminder.content,
        tracking: 'READ_ONLY_REPORT',
        goalConfirmed: false,
      });
      await expect(
        turnBuilder.build({ ...input, userId: foreignId }),
      ).rejects.toThrow('Conversa não encontrada');
      await db.scheduledMessage.update({
        where: { id: reminder.id },
        data: { automationRuleId: ruleId },
      });
      await expect(turnBuilder.build(input)).rejects.toThrow(
        'UNOWNED_HYDRATION_REMINDER',
      );
      await db.scheduledMessage.update({
        where: { id: reminder.id },
        data: {
          automationRuleId: hydrationRuleId,
          status: 'PENDING',
          sentAt: null,
        },
      });
      await expect(turnBuilder.build(input)).rejects.toThrow(
        'UNOWNED_HYDRATION_REMINDER',
      );
      await db.scheduledMessage.update({
        where: { id: reminder.id },
        data: { status: 'SENT', sentAt: reminderAt },
      });
      await db.scheduledMessage.update({
        where: { id: reminder.id },
        data: { responseExpiresAt: new Date(at.getTime() - 1) },
      });
      await expect(turnBuilder.build(input)).rejects.toThrow(
        'UNOWNED_HYDRATION_REMINDER',
      );
      expect(provider.createTextResponse).not.toHaveBeenCalled();
    });
    it('isolates another user at the inbound boundary without provider calls', async () => {
      const message = await db.message.create({
        data: {
          conversationId,
          direction: 'INBOUND',
          type: 'TEXT',
          content: realCalories,
        },
      });
      await expect(
        command.processTextMessage({
          userId: foreignId,
          messageId: message.id,
        }),
      ).resolves.toMatchObject({
        handled: false,
        reason: 'TEXT_MESSAGE_NOT_FOUND',
      });
      expect(provider.createTextResponse).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });
    it('macro P0 dinner preserves two distinct options without aggregating their ingredients into a copied plan meal', async () => {
      const first = 'Peito de frango com batata e abobrinha.';
      const second = 'Arroz branco com peixe e feijão.';
      const text = `${first} Outra ideia é ${second}`;
      outputs.push({
        ...answer(text),
        nutritionComposition: {
          previous: [],
          current: [
            composition(
              first,
              ['Peito de frango', 'batata'],
              'Peito de frango',
              ['abobrinha'],
            ),
            composition(second, ['Arroz branco', 'peixe'], 'peixe', ['feijão']),
          ],
        },
      });
      expect(
        (await inbound('Me dê uma dica para jantar hoje')).response.content,
      ).toBe(text);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
    });
    it.each([true, false])(
      'macro P0 rejects a full copied meal even when composition omits it, within or outside the declared quote: %s',
      async (withinQuote) => {
        const copied =
          'Arroz branco com peito de frango grelhado, abobrinha e feijão.';
        const fresh = 'Batata assada com peixe.';
        const text = `${fresh} Outra opção é ${copied}`;
        outputs.push(
          {
            ...answer(text),
            nutritionComposition: {
              previous: [],
              current: [
                composition(
                  withinQuote ? text : fresh,
                  ['batata', 'peixe'],
                  'peixe',
                ),
              ],
            },
          },
          answer(newDinner),
        );
        const turn = await inbound('Me dê outra opção para jantar hoje');
        expect(turn.response.content).toBe(newDinner);
        expect(provider.createTextResponse).toHaveBeenCalledTimes(2);
        const audit = await db.auditLog.findFirstOrThrow({
          where: { userId, action: 'CONVERSATION_RUNTIME_EVALUATED' },
        });
        expect(audit.metadata).toMatchObject({
          nutritionAdviceInitialViolation:
            'NUTRITION_ADVICE_REPEATS_CURRENT_MEAL',
          nutritionAdviceRetryOutcome: 'RECOVERED',
        });
      },
    );
    it.each([
      ['me dá uma dica de janta 😋!!', 'jantar', newDinner],
      [
        'me de uma dica pra jantar',
        'jantar',
        'Uma ideia aproximada para jantar é macarrão com bife bovino e cenoura.',
      ],
      [
        'o que eu como hoje a noite?',
        null,
        'Para hoje à noite, uma ideia aproximada é batata assada com peixe.',
      ],
      [
        'tô com fome, o que faço?',
        null,
        'Se está com fome, uma ideia é banana com aveia, respeitando suas restrições.',
      ],
      [
        'manda um lanche',
        'lanche',
        'Uma ideia para o lanche é banana com aveia.',
      ],
      [
        'um lanche pra tarde',
        'lanche',
        'Uma ideia para o lanche da tarde é um sanduíche de frango com pepino.',
      ],
      [
        'o que eu como antes do treino?',
        null,
        'Antes do treino, uma ideia aproximada e simples é banana com aveia.',
      ],
      [
        'que posso comer depois da academia?',
        null,
        'Depois da academia, uma ideia aproximada é um sanduíche de frango com cenoura.',
      ],
      [
        'e pro café da manhã?',
        'cafe da manha',
        'Para o café da manhã, uma ideia é aveia com banana.',
      ],
      [
        'o que eu como agora?',
        null,
        'Para comer agora, uma ideia simples é banana com aveia.',
      ],
      [
        'tô com fome agora, o que faço?',
        null,
        'Uma ideia para essa fome agora é um sanduíche de frango com pepino.',
      ],
    ] as const)(
      'macro P0 everyday language reaches controlled QA and a single public response: %s',
      async (text, meal, recommendation) => {
        outputs.push(answer(recommendation));
        const turn = await inbound(text);
        const audit = await db.auditLog.findFirstOrThrow({
          where: { userId, action: 'CONVERSATION_RUNTIME_EVALUATED' },
        });
        expect(audit.metadata).toMatchObject({
          routeKind: expect.stringMatching(
            /^(NUTRITION_GUIDANCE|ANSWER_MESSAGE)$/u,
          ),
          answerSource: 'AI',
        });
        expect(turn.response.content).toBe(recommendation);
        expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
        const payload: {
          request: string;
          nutritionGuidance: { meal: string | null; intent: string };
        } = JSON.parse(provider.createTextResponse.mock.calls[0][0].input);
        expect(payload.request).toBe(text);
        expect(payload.nutritionGuidance).toMatchObject({
          meal,
          intent: 'NUTRITION_ADVICE',
        });
      },
    );
    it('macro P0 sequence calories then dinner then snack then two options preserves targets, safety and retries', async () => {
      const calories =
        'Como aproximação para 95 kg e 60 minutos de musculação, o gasto pode ficar em torno de 350 a 550 kcal, conforme intensidade e pausas. Não é uma medição individual.';
      outputs.push(answer(calories, 'WORKOUT'));
      expect((await inbound(realCalories)).response.content).toBe(calories);
      for (const [request, meal, recommendation] of [
        ['Me dê uma dica para jantar hoje', 'jantar', newDinner],
        [
          'Me dê uma dica de lanche da tarde',
          'lanche da tarde',
          'Uma ideia para o lanche da tarde é banana com aveia.',
        ],
      ]) {
        outputs.push(answer(recommendation));
        expect((await inbound(request)).response.content).toBe(recommendation);
        const payload: {
          request: string;
          nutritionGuidance: { meal: string | null };
        } = JSON.parse(provider.createTextResponse.mock.calls.at(-1)![0].input);
        expect(payload.request).toBe(request);
        expect(payload.nutritionGuidance.meal).toBe(meal);
      }
      const text = 'Batata com peixe. Outra ideia é macarrão com bife bovino.';
      outputs.push({
        ...answer(text),
        nutritionComposition: {
          previous: [],
          current: [
            composition('Batata com peixe.', ['batata', 'peixe'], 'peixe'),
            composition(
              'macarrão com bife bovino.',
              ['macarrão', 'bife bovino'],
              'bife bovino',
            ),
          ],
        },
      });
      expect(
        (
          await inbound(
            'Me sugira duas opções de jantar para hoje, considerando meu plano alimentar atual e minhas restrições.',
          )
        ).response.content,
      ).toBe(text);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(4);
    });
    it('macro P0 elliptical substitution retains the delivered meal and clarifies missing evidence without granting permission', async () => {
      outputs.push(answer(newDinner));
      await inbound('Me dê uma dica para jantar hoje');
      outputs.push({
        ...answer('', 'NUTRITION'),
        disposition: 'CLARIFY',
        answer: null,
        followUpQuestion:
          'Qual alimento do jantar você quer substituir por ovo?',
      });
      const turn = await inbound('troca por ovo?');
      expect(turn.response.content).not.toMatch(
        /pode (?:sim|trocar)|\b\d+ ovos?\b/iu,
      );
      expect(provider.createTextResponse).toHaveBeenCalledTimes(2);
      const job = await db.aIJob.findFirstOrThrow({
        where: { userId, messageId: turn.inbound.id },
      });
      expect(job.result).toMatchObject({
        disposition: 'CLARIFY',
        domain: 'NUTRITION',
        nutritionDecisionSource: 'DOMAIN',
      });
      expect(turn.response.content).toBe(
        'Qual é o alimento original dessa troca?',
      );
    });
    it('macro P0 snack is independent from a dinner plan and failed dinner clarification', async () => {
      await db.scheduledMessage.create({
        data: {
          userId,
          conversationId,
          automationRuleId: ruleId,
          scheduledFor: new Date(at.getTime() - 1000),
          sentAt: new Date(at.getTime() - 1000),
          status: 'SENT',
          content: 'Que alimentos você tem disponíveis para uma alternativa?',
        },
      });
      const text =
        'Uma ideia aproximada para o lanche é arroz branco com peito de frango, abobrinha e feijão.';
      outputs.push(answer(text));
      expect(
        (await inbound('Me dê uma dica de lanche da tarde')).response.content,
      ).toBe(text);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
    });
    it('architecture initial two-option dinner ignores malformed auxiliary composition without a corrective call', async () => {
      const first = 'Batata com peixe.';
      const second = 'Macarrão com bife bovino.';
      outputs.push({
        ...answer(`${first} ${second}`),
        nutritionComposition: {
          previous: [],
          current: [composition(first, ['batata', 'peixe'], 'PEIXE')],
        },
      });
      const text = `${first} Outra ideia é ${second}`;
      outputs.push({
        ...answer(text),
        nutritionComposition: {
          previous: [],
          current: [
            composition(first, ['batata', 'peixe'], 'peixe'),
            composition(second, ['macarrão', 'bife bovino'], 'bife bovino'),
          ],
        },
      });
      expect(
        (
          await inbound(
            'Me sugira duas opções de jantar para hoje, considerando meu plano alimentar atual e minhas restrições.',
          )
        ).response.content,
      ).toBe(`${first} ${second}`);
      expect(provider.createTextResponse).toHaveBeenCalledTimes(1);
    });
  },
);
