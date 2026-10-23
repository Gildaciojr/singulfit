import { weeklyProgramFixture } from './workout-weekly-program.fixtures';
import { createHash } from 'node:crypto';
import { CoachCommandService } from '../../automation/coach-command.service';
import { CoachPlanningExecutionService } from '../../automation/coach-planning-execution.service';
import { CoachPlanningExecutionDispatcherService } from '../../automation/coach-planning-execution-dispatcher.service';
import { ConversationGoalShadowPipelineService } from '../../automation/conversation-goal-shadow-pipeline.service';
import { ConversationGoalShadowConfigService } from '../../automation/conversation-goal-shadow-config.service';
import { ConversationLayerOperationalConfigService } from '../../responses/conversation-layer-operational-config.service';
import { WorkoutAsyncCompletionService } from '../../automation/workout-async-completion.service';
import { AutomationService } from '../../automation/automation.service';
import { AUTOMATION_RULE_CODES } from '../../automation/automation.constants';
import { EvolutionGateway } from '../../evolution/evolution.gateway';
import { SubscriptionAccessService } from '../../subscriptions/subscription-access.service';
import { SubscriptionLifecycleService } from '../../subscriptions/subscription-lifecycle.service';
import { EntitlementsService } from '../../entitlements/entitlements.service';
import { ReservationService } from '../../entitlements/reservation.service';
import { AIRecoveryService } from '../../ai/ai-recovery.service';
import { AIWorkerService } from '../../workers/ai-worker.service';
import { EventHandlerRegistry } from '../../event-bus/event-handler.registry';
import { EventBusService } from '../../event-bus/event-bus.service';
import { OutboxService } from '../../event-bus/outbox.service';
import { OutboxDispatcherService } from '../../event-bus/outbox-dispatcher.service';
import { IntegrationEventHandlersService } from '../../event-bus/integration-event-handlers.service';
import {
  INTERNAL_EVENT,
  WORKER_NAME,
  WORKER_EVENT_TYPES,
  type WorkerName,
} from '../../event-bus/event-bus.constants';
import { BaseOutboxWorker } from '../../workers/base-outbox-worker';
import { WorkerHeartbeatService } from '../../workers/worker-heartbeat.service';
import { WorkerIdentityService } from '../../workers/worker-identity.service';
import { EventService } from '../../observability/event.service';
import { PromptService } from '../../ai/prompt.service';
import { durableTextOperation } from '../../ai/durable-text-operation.contract';
import {
  WorkoutPlanningEngineV2Service,
  WORKOUT_PLANNING_V2_EXECUTION_REVISION,
} from './workout-planning-engine-v2.service';
import { WorkoutApplicationExecutorService } from './execution/workout-application-executor.service';
import { WorkoutArtifactResolverService } from './workout-artifact-resolver.service';
import { WorkoutPlanningReadinessService } from './workout-planning-readiness.service';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import { WorkoutPlanningSafetyService } from './workout-planning-safety.service';
import { WorkoutPromptActivationService } from './workout-prompt-activation.service';
import { GenerateWorkoutPlanV2InputBuilder } from './generate-workout-plan-v2-input.builder';
import {
  routingSnapshot,
  knownDatum,
  unknownDatum,
} from '../../conversation/tests/conversation-routing.fixtures';
import { chunkWorkoutWhatsApp } from './workout-whatsapp.chunker';
import { loadArchivedHomeEvidence } from './workout-v15-archived-home.evidence';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import { WORKOUT_PLANNING_V2_PROMPT_V15 } from './workout-weekly-program.prompt';
import {
  v14Fixture,
  V14_SCENARIOS,
  type V14Scenario,
} from './workout-v14.fixtures';
import { compileWorkoutDraftV14 } from './workout-v14.compiler';
import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { WORKOUT_PLANNING_V2_PROMPT_V14 } from './workout-v14.prompt';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AIService } from '../../ai/ai.service';
import { AIUsageService } from '../../ai/ai-usage.service';
import { UsageService } from '../../usage/usage.service';
import { AuditService } from '../../observability/audit.service';
import { WorkoutPlanV2PersistenceService } from './persistence/workout-plan-v2-persistence.service';
import { WorkoutPlanV2PersistenceValidator } from './persistence/workout-plan-v2-persistence.validator';
import { PrismaWorkoutPlanV2Gateway } from './persistence/prisma-workout-plan-v2.gateway';
import { CurrentWorkoutPlanReaderService } from './current-workout-plan-reader.service';
import { WorkoutPlanV2StoredDocumentParser } from './workout-plan-v2-stored-document.parser';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import {
  homeIncidentCandidate,
  homeIncidentContext,
} from './workout-home-incident.fixtures';
import { qualityPlan } from './workout-quality.fixtures';
import { WORKOUT_PLAN_GENERATION } from '../../entitlements/entitlement.constants';
import {
  WORKOUT_PLANNING_V2_PROMPT_V12,
  WORKOUT_PLANNING_V2_PROMPT_V13,
} from './workout-planning-v2.prompt.definition';
import type { PersistWorkoutPlanV2Input } from './persistence/workout-plan-v2-persistence.contract';

const url = process.env.SINGULFIT_WORKOUT_WEEKLY_DATABASE_URL;
const attestedA2 =
  process.env.SINGULFIT_WORKOUT_WEEKLY_ISOLATION ===
    'A2_EXCLUSIVE_DISPOSABLE' &&
  /^postgresql:\/\/codex_a2:[a-zA-Z0-9_]+@127\.0\.0\.1:55473\/singulfit_workout_weekly_a1\?schema=public$/u.test(
    url ?? '',
  );
if (
  url &&
  !attestedA2 &&
  (process.env.SINGULFIT_WORKOUT_WEEKLY_ISOLATION !==
    'OWNED_LOOPBACK_DISPOSABLE' ||
    !/^postgresql:\/\/sf_canary_local:[a-f0-9]+@127\.0\.0\.1:55466\/sf_workout_weekly_offline\?schema=public$/u.test(
      url,
    ))
)
  throw new Error(
    'V14 integration requires its exclusive local disposable database',
  );

(url ? describe : describe.skip)(
  'V15 weekly slots PostgreSQL and immutable V12-V14, no provider',
  () => {
    const prisma = new PrismaClient({
      datasources: {
        db: {
          url: url ?? 'postgresql://disabled:disabled@127.0.0.1:1/disabled',
        },
      },
    });
    const db = prisma as unknown as PrismaService;
    const config = new ConfigService({
      OPENAI_TEXT_INPUT_COST_PER_1M_USD: '0.75',
      OPENAI_TEXT_OUTPUT_COST_PER_1M_USD: '4.50',
    });
    const ai = new AIService(
      db,
      {} as never,
      {} as never,
      new AIUsageService(db, config),
      {} as never,
      new UsageService(db, {} as never),
      config,
      new EventBusService(db),
    );
    const service = new WorkoutPlanV2PersistenceService(
      new PrismaWorkoutPlanV2Gateway(db),
      new WorkoutPlanV2PersistenceValidator(),
      new AuditService(db),
      ai,
    );
    const reader = new CurrentWorkoutPlanReaderService(
      db,
      new WorkoutPlanV2StoredDocumentParser(),
    );
    let serial = 0;
    const ownedUsers: string[] = [];
    const ownedPlans: string[] = [];
    let verified = false;
    beforeAll(async () => {
      const [v] = await prisma.$queryRaw<
        readonly {
          version: string;
          directory: string;
          database: string;
          role: string;
          port: number;
          listen: string;
          external: number;
        }[]
      >`
      SELECT version(),current_setting('data_directory') directory,current_database() database,current_user role,inet_server_port() port,
      current_setting('listen_addresses') listen,(SELECT count(*)::int FROM pg_stat_activity WHERE client_addr IS NOT NULL AND client_addr <> '127.0.0.1'::inet) external`;
      if (attestedA2) {
        expect(v.version).toContain('PostgreSQL 16.');
        expect(v.directory).toBe('/var/lib/postgresql/data');
        expect(v).toMatchObject({
          database: 'singulfit_workout_weekly_a1',
          role: 'codex_a2',
          port: 5432,
          listen: '*',
        });
      } else {
        expect(v.version).toContain('PostgreSQL 16.15');
        expect(v.directory.replace(/\\/gu, '/')).toMatch(
          /\/singulfit-canary-pg16-20261016\/pgdata$/u,
        );
        expect(v).toMatchObject({
          database: 'sf_workout_weekly_offline',
          role: 'sf_canary_local',
          port: 55466,
          listen: '127.0.0.1',
          external: 0,
        });
      }
      expect(
        await prisma.user.count({
          where: { id: { not: { startsWith: 'weekly-offline-' } } },
        }),
      ).toBe(0);
      serial = await prisma.user.count();
      verified = true;
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      if (!verified) return;
      for (const userId of ownedUsers)
        await prisma.outboxEvent.deleteMany({
          where: {
            OR: [
              { aggregateId: userId },
              { payload: { path: ['userId'], equals: userId } },
            ],
          },
        });
      await prisma.user.deleteMany({ where: { id: { in: ownedUsers } } });
      await prisma.plan.deleteMany({ where: { id: { in: ownedPlans } } });
      ownedUsers.length = 0;
      ownedPlans.length = 0;
    });
    afterAll(() => prisma.$disconnect());
    const contracts = [
      {
        type: 'BASIC',
        version: 'legacy-v1',
        limit: 1,
        unlimited: false,
        price: '29.90',
        images: 5,
      },
      {
        type: 'BASIC',
        version: 'basic-v2',
        limit: 2,
        unlimited: false,
        price: '29.90',
        images: 30,
      },
      {
        type: 'PREMIUM',
        version: 'legacy-v1',
        limit: 6,
        unlimited: false,
        price: '69.90',
        images: 150,
      },
      {
        type: 'PREMIUM',
        version: 'legacy-v1',
        limit: 0,
        unlimited: true,
        price: '69.90',
        images: 0,
      },
    ] as const;
    async function subscribe(
      userId: string,
      contract: (typeof contracts)[number],
      status:
        | 'ACTIVE'
        | 'PENDING_PAYMENT'
        | 'CANCELED'
        | 'EXPIRED'
        | 'PAST_DUE' = 'ACTIVE',
    ) {
      // Fail rather than reuse or alter an existing commercial contract.
      const plan = await prisma.plan.create({
        data: {
          type: contract.type,
          contractVersion: contract.version,
          name: `weekly-offline-${userId}`,
          price: contract.price,
          imageLimit: contract.images,
          isCurrentOffer: false,
        },
      });
      ownedPlans.push(plan.id);
      await prisma.planEntitlement.create({
        data: {
          plan: { connect: { id: plan.id } },
          entitlement: { connect: { code: WORKOUT_PLAN_GENERATION } },
          value: contract.limit,
          unlimited: contract.unlimited,
        },
      });
      return prisma.subscription.create({
        data: {
          userId,
          planId: plan.id,
          status,
          amount: contract.price,
          currentPeriodStart: new Date('2020-01-01'),
          currentPeriodEnd: new Date('2099-01-01'),
          gracePeriodEnd: new Date('2099-02-01'),
        },
      });
    }
    async function pending(
      version = 15,
      scenario: V14Scenario = 'HOME',
    ): Promise<PersistWorkoutPlanV2Input> {
      if (!verified) throw new Error('Isolation not verified');
      const id = `weekly-offline-${++serial}`;
      const at = new Date('2026-10-16T15:00:00Z');
      await prisma.user.create({
        data: {
          id,
          phone: `+120255509${String(serial).padStart(2, '0')}`,
          onboardingCompleted: true,
        },
      });
      ownedUsers.push(id);
      const profile = await prisma.fitnessProfile.create({
        data: {
          userId: id,
          gender: 'FEMALE',
          birthDate: new Date('1991-01-01'),
          heightCm: 170,
          currentWeightKg: 78,
          targetWeightKg: 72,
          activityLevel: 'MODERATE',
          goal: 'WEIGHT_LOSS',
        },
      });
      const definition =
        version === 15
          ? WORKOUT_PLANNING_V2_PROMPT_V15
          : version === 14
            ? WORKOUT_PLANNING_V2_PROMPT_V14
            : version === 12
              ? WORKOUT_PLANNING_V2_PROMPT_V12
              : WORKOUT_PLANNING_V2_PROMPT_V13;
      const prompt = await prisma.promptVersion.upsert({
        where: {
          name_version: { name: definition.name, version: definition.version },
        },
        update: {},
        create: {
          name: definition.name,
          version: definition.version,
          prompt: definition.instructions,
        },
      });
      const fixture = v14Fixture(scenario);
      const context = version >= 14 ? fixture.context : homeIncidentContext();
      const strategy = new WorkoutPlanningStrategyService().build(
        context,
        version,
      );
      const original = homeIncidentCandidate();
      const candidate =
        version === 15
          ? compileWorkoutWeeklyProgram(
              JSON.stringify(weeklyProgramFixture(scenario).program),
              context,
              strategy,
            )
          : version === 14
            ? compileWorkoutDraftV14(fixture.draft, context, strategy)
            : version === 12
              ? original
              : {
                  ...original,
                  sessions: original.sessions.map((s) => ({
                    ...s,
                    blocks: s.blocks.map((b) => ({
                      ...b,
                      activities: b.activities.map((a) =>
                        a.movementPattern === 'PUSH'
                          ? {
                              ...a,
                              name: 'Flexão com joelhos no chão',
                              instruction:
                                'Mantenha joelhos no chão e amplitude confortável.',
                              publicIdentity: {
                                plane: 'HORIZONTAL' as const,
                                targetRegion: 'CHEST' as const,
                                bodyPosition: 'KNEELING' as const,
                                jointAction: null,
                              },
                            }
                          : a,
                      ),
                    })),
                  })),
                };
      const validation = new WorkoutPlanV2Validator().validate(
        candidate,
        context,
        strategy,
        true,
        true,
        true,
        true,
        version >= 13,
        version >= 15 ? 15 : 14,
      );
      expect(validation.status).not.toBe('INVALID');
      const job = await prisma.aIJob.create({
        data: {
          userId: id,
          type: 'WORKOUT',
          status: 'PROCESSING',
          promptVersionId: prompt.id,
          operationKey: `${id}-operation`,
          attempts: 1,
          startedAt: at,
        },
      });
      await prisma.entitlementDefinition.upsert({
        where: { code: WORKOUT_PLAN_GENERATION },
        update: {},
        create: {
          code: WORKOUT_PLAN_GENERATION,
          name: 'Synthetic local usage',
        },
      });
      await prisma.usageBucket.create({
        data: {
          userId: id,
          entitlementCode: WORKOUT_PLAN_GENERATION,
          reserved: 1,
          periodStart: new Date('2020-01-01'),
          periodEnd: new Date('2099-01-01'),
        },
      });
      await prisma.usageEvent.create({
        data: {
          userId: id,
          aiJobId: job.id,
          entitlementCode: WORKOUT_PLAN_GENERATION,
          quantity: 1,
        },
      });
      const output = {
        ...qualityPlan(),
        ...candidate,
        strategy,
        validation,
        generationMetadata: {
          engineVersion: 2 as const,
          aiJobId: job.id,
          promptVersionId: prompt.id,
          operationKey: job.operationKey!,
          model: 'offline-authored-not-provider',
          generatedAt: at.toISOString(),
          reused: false,
        },
      };
      const storedResult = {
        ...(version >= 14
          ? {
              generationContract:
                version === 15 ? 'WEEKLY_SLOTS_V15' : 'PLAN_DRAFT_V14',
              draftOutput: JSON.stringify(
                version === 15
                  ? weeklyProgramFixture(scenario).program
                  : fixture.draft,
              ),
            }
          : {}),
        candidateOutput: JSON.stringify(candidate),
        model: 'offline-authored-not-provider',
        ...(version >= 13 ? { executionSafetyPolicy: 'EXECUTABLE_V13' } : {}),
      };
      return {
        ownership: { userId: id, profileId: profile.id },
        calendarWeekdays: candidate.sessions.map((s) => s.weekday!),
        generation: {
          status: 'PENDING_COMPLETION',
          aiJobId: job.id,
          operationKey: job.operationKey!,
          output,
          reused: false,
          storedResult,
          completion: {
            userId: id,
            aiJobId: job.id,
            jobType: 'WORKOUT',
            result: storedResult,
            response: {
              responseId: `${id}-synthetic-response`,
              model: 'offline-authored-not-provider',
              outputText: storedResult.candidateOutput,
              promptTokens: 10,
              completionTokens: 20,
              totalTokens: 30,
            },
          },
        },
      };
    }
    it.each([12, 13, 14])(
      'atomically persists V%s, reads the exact document and renders faithful WhatsApp without sending',
      async (version) => {
        const input = await pending(version);
        await service.persist(input);
        const current = await reader.read(input.ownership.userId, true);
        expect(current.status).toBe('AVAILABLE');
        if (current.status !== 'AVAILABLE')
          throw new Error('Missing persisted plan');
        expect(current.plan.document.sessions).toEqual(
          input.generation.output.sessions,
        );
        const overview = await reader.present(
          input.ownership.userId,
          'Mostre meu treino atual',
          new Date('2026-10-16T15:00:00Z'),
          true,
        );
        expect(overview).toContain('Sessão 3');
        const text = await reader.present(
          input.ownership.userId,
          'Mostre meu treino de hoje',
          new Date('2026-10-16T15:00:00Z'),
          true,
        );
        expect(text).toContain('Agachamento livre');
        expect(text).toContain(
          version === 12 ? 'Flexão na parede' : 'Flexão com joelhos no chão',
        );
        expect(
          (
            await prisma.aIJob.findUniqueOrThrow({
              where: { id: input.generation.aiJobId },
            })
          ).status,
        ).toBe('COMPLETED');
        expect(
          await prisma.aIUsage.count({
            where: { aiJobId: input.generation.aiJobId },
          }),
        ).toBe(1);
        expect(
          await prisma.usageBucket.findFirst({
            where: { userId: input.ownership.userId },
          }),
        ).toMatchObject({ used: 1, reserved: 0 });
      },
    );
    it.each(V14_SCENARIOS)(
      'persists compiled %s, reads/project/replays exact sessions without duplicate effects',
      async (scenario) => {
        const input = await pending(15, scenario);
        await service.persist(input);
        const fullProjection = new WorkoutPlanV2Formatter()
          .format(input.generation.output)
          .join('\n');
        for (const rule of input.generation.output.progression) {
          expect(fullProjection).toContain(rule.conditionCode);
          expect(fullProjection).toContain(rule.actionCode);
        }
        const current = await reader.read(input.ownership.userId, true);
        expect(current.status).toBe('AVAILABLE');
        if (current.status !== 'AVAILABLE')
          throw new Error('Missing V14 document');
        expect(current.plan.document.sessions).toEqual(
          input.generation.output.sessions,
        );
        const overview = await reader.present(
          input.ownership.userId,
          'Mostre meu treino atual',
          new Date('2026-10-16T15:00:00Z'),
          true,
        );
        expect(overview).toContain('Sessão 3');
        for (let ordinal = 1; ordinal <= 3; ordinal++) {
          const text = await reader.present(
            input.ownership.userId,
            'Mostre o treino da sessão ' + ordinal,
            new Date('2026-10-16T15:00:00Z'),
            true,
          );
          for (const b of input.generation.output.sessions[ordinal - 1].blocks)
            for (const a of b.activities) {
              // Existing formatter intentionally names endurance by mode. Verify the
              // exact instructions and dose, not a generated editorial alias.
              expect(text).toContain(
                a.kind === 'ENDURANCE'
                  ? a.mode === 'RUN'
                    ? 'Corrida'
                    : a.mode === 'CYCLE'
                      ? 'Ciclismo'
                      : 'Caminhada'
                  : a.name,
              );
              expect(text).toContain(a.instruction);
              if (a.kind === 'ENDURANCE') {
                // Read the public clock back in seconds: decimal minutes are
                // intentionally presented as 1min15 / 1min30 rather than 1.25.
                const shownSeconds = [
                  ...text.matchAll(
                    /(?:(\d+)\s*min(?:(\d{2})(?!\d))?|(\d+)s)/gu,
                  ),
                ].map((match) =>
                  match[3]
                    ? Number(match[3])
                    : Number(match[1]) * 60 + Number(match[2] ?? 0),
                );
                expect(shownSeconds).toContain(
                  Math.round(a.durationMinutes * 60),
                );
              }
              if (a.kind === 'STRENGTH') {
                const execution = a.prescription?.execution;
                expect(execution).toBeTruthy();
                expect(text).toContain(
                  `${execution?.minimum}–${execution?.maximum}`,
                );
                // The AMRAP clock owns repetitions of the circuit; one set per
                // movement is displayed as its dose without a redundant "1 série".
                if (scenario === 'CROSSFIT' && a.sets === 1) {
                  expect(text).toContain('AMRAP');
                  expect(text).toContain('o máximo de voltas com boa técnica');
                } else
                  expect(text).toContain(
                    `${a.sets} ${a.sets === 1 ? 'série' : 'séries'}`,
                  );
              }
            }
        }
        const counts = async () => [
          await prisma.workoutPlan.count(),
          await prisma.workoutDay.count(),
          await prisma.workoutExercise.count(),
          await prisma.aIUsage.count(),
          await prisma.outboxEvent.count(),
        ];
        const before = await counts();
        expect((await service.persist(input)).persistence).toBe('REUSED');
        expect(await counts()).toEqual(before);
        expect(
          await prisma.aIUsage.count({
            where: { aiJobId: input.generation.aiJobId },
          }),
        ).toBe(1);
      },
    );
    (process.env.SINGULFIT_WORKOUT_V15_EVIDENCE_DIR ? it : it.skip)(
      'persists a newly compiled archived real HOME candidate with a NEW SYNTHETIC AIJob',
      async () => {
        const directory = process.env.SINGULFIT_WORKOUT_V15_EVIDENCE_DIR;
        if (!directory) throw new Error('EVIDENCE_DIRECTORY_REQUIRED');
        const archived = loadArchivedHomeEvidence(directory);
        expect(archived.job.status).toBe('FAILED');
        const input = await pending(15, 'HOME');
        const model = 'archived-provider-content-offline-only';
        const output = {
          ...input.generation.output,
          ...archived.candidate,
          referenceDate: archived.context.referenceDate,
          strategy: archived.strategy,
          validation: archived.validation,
          generationMetadata: {
            ...input.generation.output.generationMetadata,
            model,
          },
        };
        const storedResult = {
          ...input.generation.storedResult,
          draftOutput: archived.text,
          candidateOutput: JSON.stringify(archived.candidate),
          model,
        };
        const replay: PersistWorkoutPlanV2Input = {
          ...input,
          calendarWeekdays: archived.candidate.sessions.map(
            (session) => session.weekday!,
          ),
          generation: {
            ...input.generation,
            status: 'PENDING_COMPLETION',
            reused: false,
            output,
            storedResult,
            completion: {
              ...input.generation.completion!,
              result: storedResult,
              response: {
                ...input.generation.completion!.response,
                responseId: `${input.ownership.userId}-synthetic-offline`,
                model,
                outputText: archived.text,
              },
            },
          },
        };
        const created = await service.persist(replay);
        expect(created.persistence).toBe('CREATED');
        const current = await reader.read(input.ownership.userId, true);
        expect(current.status).toBe('AVAILABLE');
        if (current.status !== 'AVAILABLE')
          throw new Error('ARCHIVED_HOME_REPLAY_NOT_PERSISTED');
        expect(current.plan.document.sessions).toEqual(
          archived.candidate.sessions,
        );
        const full = await reader.present(
          input.ownership.userId,
          'Mostre meu treino atual',
          new Date('2026-10-16T15:00:00Z'),
          true,
        );
        for (const label of ['Sessão 1', 'Sessão 2', 'Sessão 3'])
          expect(full).toContain(label);
        const session = await reader.present(
          input.ownership.userId,
          'Mostre meu treino de hoje',
          new Date('2026-10-16T15:00:00Z'),
          true,
        );
        const a = session.indexOf('🔥 *Aquecimento*');
        const b = session.indexOf('💪 *Força principal*');
        const c = session.indexOf('🧘 *Finalização*');
        expect(a).toBeGreaterThanOrEqual(0);
        expect(b).toBeGreaterThan(a);
        expect(c).toBeGreaterThan(b);
        const reused = await service.persist(replay);
        expect(reused.persistence).toBe('REUSED');
        expect(reused.aggregate.id).toBe(created.aggregate.id);
        expect(
          await prisma.workoutPlan.count({
            where: { aiJobId: replay.generation.aiJobId },
          }),
        ).toBe(1);
        expect(
          await prisma.aIUsage.count({
            where: { aiJobId: replay.generation.aiJobId },
          }),
        ).toBe(1);
        expect(archived.job.status).toBe('FAILED');
      },
    );
    (process.env.SINGULFIT_WORKOUT_V15_EVIDENCE_DIR ? it.each : it.skip.each)(
      contracts,
    )(
      'delivers archived HOME with real $type $version access, workers, retry and isolation',
      async (contract) => {
        const directory = process.env.SINGULFIT_WORKOUT_V15_EVIDENCE_DIR;
        if (!directory) throw new Error('EVIDENCE_DIRECTORY_REQUIRED');
        const archived = loadArchivedHomeEvidence(directory);
        const original = durableTextOperation(archived.job.result);
        if (!original) throw new Error('ARCHIVED_CONTINUATION_REQUIRED');
        const input = await pending(15, 'HOME');
        const id = input.ownership.userId;
        const other = `weekly-offline-${++serial}`;
        await prisma.user.create({
          data: {
            id: other,
            phone: `+120255509${String(serial).padStart(2, '0')}`,
            onboardingCompleted: true,
          },
        });
        ownedUsers.push(other);
        const conversation = await prisma.conversation.create({
          data: {
            userId: id,
            phoneNumber: (
              await prisma.user.findUniqueOrThrow({ where: { id } })
            ).phone,
          },
        });
        const source = await prisma.message.create({
          data: {
            conversationId: conversation.id,
            direction: 'INBOUND',
            type: 'TEXT',
            content: 'Monte meu treino em casa três vezes por semana',
            timestamp: new Date('2026-10-16T15:00:00Z'),
          },
        });
        const bus = new EventBusService(db);
        const prompts = new PromptService(db);
        const replayAI = new AIService(
          db,
          prompts,
          {} as never,
          new AIUsageService(db, config),
          {} as never,
          new UsageService(db, {} as never),
          config,
          bus,
        );
        const engine = new WorkoutPlanningEngineV2Service(
          new WorkoutArtifactResolverService(),
          new WorkoutPlanningReadinessService(),
          new WorkoutPlanningContextBuilder(),
          new WorkoutPlanningStrategyService(),
          new WorkoutPlanningSafetyService(),
          new WorkoutPlanV2Validator(),
          replayAI,
          new AuditService(db),
          new WorkoutPromptActivationService(prompts, db),
        );
        const base = routingSnapshot();
        const snapshot = {
          ...base,
          identity: {
            ...base.identity,
            userId: knownDatum(id),
            onboardingCompleted: knownDatum(true),
          },
          training: {
            ...base.training,
            primaryGoal: knownDatum('WEIGHT_LOSS' as const),
            preferredModality: knownDatum('HOME_WORKOUT'),
            experienceLevel: knownDatum('BEGINNER'),
            environment: knownDatum('HOME'),
            weeklyFrequency: knownDatum(3),
            sessionDurationMinutes: knownDatum(35),
            availableEquipment: unknownDatum<readonly string[]>(),
          },
          routine: {
            ...base.routine,
            availableTrainingDays: knownDatum([
              'MONDAY',
              'WEDNESDAY',
              'FRIDAY',
            ]),
          },
          restrictions: {
            ...base.restrictions,
            physicalLimitations: knownDatum([]),
          },
        };
        const built = await new GenerateWorkoutPlanV2InputBuilder(
          {} as never, // The synthetic snapshot is supplied explicitly below.
          db,
          reader,
        ).build({
          userId: id,
          profileId: input.ownership.profileId,
          snapshot,
          referenceDate: new Date(archived.context.referenceDate),
          currentMessage:
            'Monte meu treino em casa para emagrecer, três vezes por semana, segunda, quarta e sexta.',
          requestId: source.id,
          recognizedContext: {
            objective: { status: 'CONFIRMED', value: 'WEIGHT_LOSS' },
          },
        });
        const applicationInput = {
          ownership: input.ownership,
          generationInput: built.generationInput,
          executionContext: {
            sourceMessageId: source.id,
            correlationId: source.id,
          },
        };
        const operationKey = `workout-planning-v2:${createHash('sha256').update(`${id}:15:${WORKOUT_PLANNING_V2_EXECUTION_REVISION}:request:${source.id}`).digest('hex')}`;
        const payload = JSON.parse(original.requestInput) as Record<
          string,
          unknown
        >;
        const frozen = JSON.parse(original.executionContext) as Record<
          string,
          unknown
        >;
        const storedResult = {
          ...input.generation.storedResult,
          draftOutput: archived.text,
          candidateOutput: JSON.stringify(archived.candidate),
          durableTextOperation: {
            ...original,
            attempts: [],
            requestInput: JSON.stringify({
              ...payload,
              ownership: input.ownership,
              currentRequest: built.generationInput.currentRequest,
            }),
            executionContext: JSON.stringify({ ...frozen, applicationInput }),
          },
        };
        const replay: PersistWorkoutPlanV2Input = {
          ...input,
          generation: {
            ...input.generation,
            status: 'PENDING_COMPLETION',
            reused: false,
            operationKey,
            output: {
              ...input.generation.output,
              ...archived.candidate,
              referenceDate: archived.context.referenceDate,
              strategy: archived.strategy,
              validation: archived.validation,
              generationMetadata: {
                ...input.generation.output.generationMetadata,
                operationKey,
              },
            },
            storedResult,
            completion: {
              ...input.generation.completion!,
              result: storedResult,
            },
          },
        };
        await prisma.aIJob.update({
          where: { id: input.generation.aiJobId },
          data: { operationKey },
        });
        const access = new SubscriptionAccessService(db);
        const subscription = await subscribe(id, contract);
        await prisma.usageEvent.deleteMany({ where: { userId: id } });
        await prisma.usageBucket.deleteMany({ where: { userId: id } });
        const reservations = new ReservationService(
          db,
          new EntitlementsService(db, access),
        );
        await reservations.reserveCommercialUsage({
          userId: id,
          aiJobId: input.generation.aiJobId,
          entitlementCode: WORKOUT_PLAN_GENERATION,
        });
        const persisted = await service.persist(replay);
        expect(persisted.persistence).toBe('CREATED');
        expect(input.generation.aiJobId).not.toBe(archived.job.id);
        const rule = await prisma.automationRule.upsert({
          where: { code: AUTOMATION_RULE_CODES.DAILY_COACH },
          update: {},
          create: {
            code: AUTOMATION_RULE_CODES.DAILY_COACH,
            name: 'Local delivery test',
          },
        });
        expect(rule.enabled).toBe(true);
        const planningDispatcher = new CoachPlanningExecutionDispatcherService(
          {} as never,
          {} as never,
          {} as never,
          undefined,
          undefined,
          undefined,
          undefined,
          reader,
        );
        const planning = new CoachPlanningExecutionService(planningDispatcher);
        const shadowSettings = new ConfigService({
          CONVERSATION_GOAL_SHADOW_ENABLED: 'false',
          CONVERSATION_LAYER_MODE: 'OFF',
        });
        const shadow = new ConversationGoalShadowPipelineService(
          new ConversationGoalShadowConfigService(
            shadowSettings,
            new ConversationLayerOperationalConfigService(shadowSettings),
          ),
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          new AuditService(db),
        );
        const commands = new CoachCommandService(
          db,
          planning,
          bus,
          shadow,
          undefined,
          undefined,
          undefined,
          undefined,
          reader,
        );
        const registry = new EventHandlerRegistry();
        const completion = new WorkoutAsyncCompletionService(
          db,
          new WorkoutApplicationExecutorService(engine, service),
          new WorkoutPlanV2Formatter(),
          commands,
          registry,
        );
        completion.onModuleInit();
        await prisma.subscription.create({
          data: {
            userId: other,
            planId: subscription.planId,
            status: 'ACTIVE',
            amount: contract.price,
            currentPeriodStart: subscription.currentPeriodStart,
            currentPeriodEnd: subscription.currentPeriodEnd,
          },
        });
        const authorization = jest.spyOn(access, 'requireAccessInTransaction');
        const lifecycle = new SubscriptionLifecycleService(
          db,
          {} as never,
          {} as never,
          access,
        );
        expect(await lifecycle.authorizeOrNotify(id, source.id)).toBe(true);
        const grant = await new EntitlementsService(
          db,
          access,
        ).resolveCommercialGrant(id, WORKOUT_PLAN_GENERATION);
        expect(grant).toMatchObject({
          limit: contract.unlimited ? null : contract.limit,
          unlimited: contract.unlimited,
          planType: contract.type,
        });
        const sent: { number: string; text: string }[] = [];
        let transportAttempts = 0;
        const transport = jest.fn(
          (request: { number: string; text: string }) => {
            transportAttempts++;
            if (transportAttempts === 2)
              return Promise.reject(new Error('SIMULATED_TRANSPORT_FAILURE'));
            sent.push(request);
            return Promise.resolve({
              externalMessageId: `offline-${sent.length}`,
            });
          },
        );
        const gateway = { sendText: transport } as unknown as EvolutionGateway;
        const automation = new AutomationService(
          db,
          {} as never,
          {} as never,
          gateway,
          access,
          bus,
          {} as never,
          {} as never,
          {} as never,
        );
        const handlers = new IntegrationEventHandlersService(
          registry,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          commands,
          automation,
          {} as never,
          {} as never,
          {
            afterCoachResponseSent: jest.fn().mockResolvedValue(undefined),
          } as never,
          {} as never,
        );
        handlers.onModuleInit();
        const settings = new ConfigService({
          WORKER_ROLE: 'ALL',
          WORKER_POLL_MS: '250',
          OUTBOX_BATCH_SIZE: '100',
          OUTBOX_MAX_ATTEMPTS: '5',
        });
        const events = new EventService(db);
        const dispatcher = new OutboxDispatcherService(
          new OutboxService(db, settings, events, new AuditService(db)),
          registry,
        );
        const instance = `weekly-offline-delivery-${id}`;
        const identity = new WorkerIdentityService(
          new ConfigService({ WORKER_INSTANCE_ID: instance }),
        );
        const heartbeat = new WorkerHeartbeatService(db, events);
        // Production loop/claim/dispatch/lifecycle and AI recovery participate.
        // Unrelated retention, proactive generation and billing maintenance stay off.
        class DeliveryWorker extends BaseOutboxWorker {
          constructor(name: WorkerName) {
            super(
              name,
              WORKER_EVENT_TYPES[name],
              dispatcher,
              settings,
              heartbeat,
              identity,
            );
          }
        }
        const recovery = new AIRecoveryService(
          db,
          new UsageService(db, new EntitlementsService(db, access)),
          events,
          replayAI,
        );
        const aiWorker = new AIWorkerService(
          dispatcher,
          settings,
          heartbeat,
          identity,
          recovery,
        );
        let automationWorker = new DeliveryWorker(WORKER_NAME.AUTOMATION);
        try {
          const requested = await bus.publish({
            eventType: INTERNAL_EVENT.WORKOUT_ASYNC_COMPLETION,
            aggregateType: 'AI_JOB',
            aggregateId: input.generation.aiJobId,
            payload: { userId: id },
          });
          await aiWorker.onApplicationBootstrap();
          expect(
            await prisma.outboxEvent.findUniqueOrThrow({
              where: { id: requested.id },
            }),
          ).toMatchObject({ status: 'PROCESSED', lastError: null });
          const coach = await prisma.coachMessage.findFirstOrThrow({
            where: { userId: id },
          });
          const parts = await prisma.scheduledMessage.findMany({
            where: { userId: id },
            orderBy: { scheduledFor: 'asc' },
          });
          expect(parts.length).toBeGreaterThan(1);
          expect(parts.map((part) => part.content)).toEqual(
            chunkWorkoutWhatsApp(coach.content, 3400),
          );
          expect(parts.every((part) => part.content.length <= 3400)).toBe(true);
          const unchunked = parts
            .map((part, i) =>
              i === 0
                ? part.content
                : part.content.replace(/^➡️ \*Continuação[^\n]+\*\n\n/u, ''),
            )
            .join('\n\n');
          expect(unchunked).toBe(coach.content.trim());
          const phases = [
            ...coach.content.matchAll(
              /🔥 \*Aquecimento\*|💪 \*Força principal\*|🧘 \*Finalização\*/gu,
            ),
          ].map((match) => match[0]);
          expect(phases).toEqual(
            Array.from({ length: 3 }, () => [
              '🔥 *Aquecimento*',
              '💪 *Força principal*',
              '🧘 *Finalização*',
            ]).flat(),
          );
          const batch = await prisma.outboxEvent.findFirstOrThrow({
            where: {
              eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
              aggregateId: parts[0].id,
            },
          });
          await automationWorker.onApplicationBootstrap();
          const failed = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: batch.id },
          });
          expect(failed.status).toBe('FAILED');
          expect(failed.processedAt).toBeNull();
          expect(sent).toHaveLength(1);
          expect(
            await prisma.scheduledMessage.findUniqueOrThrow({
              where: { id: parts[0].id },
            }),
          ).toMatchObject({ status: 'SENT', attempts: 1 });
          expect(
            await prisma.scheduledMessage.findUniqueOrThrow({
              where: { id: parts[1].id },
            }),
          ).toMatchObject({
            status: 'FAILED',
            sentAt: null,
            externalMessageId: null,
            leaseExpiresAt: null,
          });
          expect(
            await prisma.scheduledMessage.count({
              where: {
                id: { in: parts.slice(2).map((p) => p.id) },
                status: 'SENT',
              },
            }),
          ).toBe(0);
          // Simulate a crash before transport: both claims remain active in SQL.
          await automationWorker.beforeApplicationShutdown();
          await prisma.outboxEvent.update({
            where: { id: batch.id },
            data: { status: 'PROCESSING', claimedAt: new Date() },
          });
          await prisma.scheduledMessage.update({
            where: { id: parts[1].id },
            data: {
              status: 'SENDING',
              leaseExpiresAt: new Date(Date.now() + 60000),
            },
          });
          automationWorker = new DeliveryWorker(WORKER_NAME.AUTOMATION);
          await automationWorker.onApplicationBootstrap();
          expect(sent).toHaveLength(1);
          expect(
            (
              await prisma.outboxEvent.findUniqueOrThrow({
                where: { id: batch.id },
              })
            ).status,
          ).toBe('PROCESSING');
          await prisma.outboxEvent.update({
            where: { id: batch.id },
            data: { claimedAt: new Date(0) },
          });
          await prisma.scheduledMessage.update({
            where: { id: parts[1].id },
            data: { leaseExpiresAt: new Date(0) },
          });
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            if (
              (
                await prisma.outboxEvent.findUniqueOrThrow({
                  where: { id: batch.id },
                })
              ).status === 'PROCESSED'
            )
              break;
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          expect(
            (
              await prisma.outboxEvent.findUniqueOrThrow({
                where: { id: batch.id },
              })
            ).status,
          ).toBe('PROCESSED');
          expect(sent.map((s) => s.text)).toEqual(parts.map((p) => p.content));
          expect(new Set(sent.map((s) => s.number))).toEqual(
            new Set([
              (await prisma.user.findUniqueOrThrow({ where: { id } })).phone,
            ]),
          );
          expect(authorization).toHaveBeenCalled();
          const counts = async () => [
            await prisma.workoutPlan.count({ where: { userId: id } }),
            await prisma.workoutExercise.count({
              where: {
                workoutDay: { workoutPlan: { id: persisted.aggregate.id } },
              },
            }),
            await prisma.aIUsage.count({ where: { userId: id } }),
            await prisma.coachMessage.count({ where: { userId: id } }),
            await prisma.scheduledMessage.count({ where: { userId: id } }),
          ];
          const beforeReplay = await counts();
          await bus.publish({
            eventType: requested.eventType,
            aggregateType: requested.aggregateType,
            aggregateId: requested.aggregateId,
            payload: { userId: id },
          });
          await prisma.outboxEvent.update({
            where: { id: requested.id },
            data: {
              status: 'FAILED',
              claimedAt: null,
              processedAt: null,
              availableAt: new Date(0),
            },
          });
          await aiWorker.drain();
          expect(
            await prisma.outboxEvent.findUniqueOrThrow({
              where: { id: requested.id },
            }),
          ).toMatchObject({ status: 'PROCESSED', lastError: null });
          await prisma.outboxEvent.update({
            where: { id: batch.id },
            data: {
              status: 'FAILED',
              claimedAt: null,
              processedAt: null,
              availableAt: new Date(0),
            },
          });
          await automationWorker.drain();
          expect(await counts()).toEqual(beforeReplay);
          expect(sent.map((s) => s.text)).toEqual(parts.map((p) => p.content));
          const current = await reader.read(id, true);
          expect(current.status).toBe('AVAILABLE');
          if (current.status !== 'AVAILABLE')
            throw new Error('CURRENT_PLAN_REQUIRED');
          expect(current.plan.document.sessions).toEqual(
            archived.candidate.sessions,
          );
          expect((await reader.read(other, true)).status).toBe('NO_PLAN');
          await expect(
            commands.deliverWorkoutCompletion({
              userId: other,
              messageId: source.id,
              aiJobId: input.generation.aiJobId,
              content: coach.content,
            }),
          ).rejects.toThrow('ownership');
          expect(
            await prisma.scheduledMessage.count({ where: { userId: other } }),
          ).toBe(0);
          for (const text of ['meu treino', 'próximo treino']) {
            const query = await prisma.message.create({
              data: {
                conversationId: conversation.id,
                direction: 'INBOUND',
                type: 'TEXT',
                content: text,
                timestamp: new Date('2026-10-16T15:05:00Z'),
              },
            });
            expect(
              (
                await commands.processTextMessage({
                  userId: id,
                  messageId: query.id,
                })
              ).handled,
            ).toBe(true);
            const response = await prisma.coachMessage.findFirstOrThrow({
              where: {
                userId: id,
                context: { path: ['messageId'], equals: query.id },
              },
            });
            expect(response.content).toBe(
              await reader.present(id, text, query.timestamp),
            );
            expect(response.content).toMatch(/Sessão [123]/u);
            expect(response.content).not.toContain('Não consegui apresentar');
            await automationWorker.drain();
          }
          const otherPhone = (
            await prisma.user.findUniqueOrThrow({ where: { id: other } })
          ).phone;
          const otherConversation = await prisma.conversation.create({
            data: { userId: other, phoneNumber: otherPhone },
          });
          const otherQuery = await prisma.message.create({
            data: {
              conversationId: otherConversation.id,
              direction: 'INBOUND',
              type: 'TEXT',
              content: 'meu treino',
              timestamp: new Date('2026-10-16T15:06:00Z'),
            },
          });
          expect(
            (
              await commands.processTextMessage({
                userId: other,
                messageId: otherQuery.id,
              })
            ).handled,
          ).toBe(true);
          await automationWorker.drain();
          const otherSent = sent.filter(
            (message) => message.number === otherPhone,
          );
          expect(otherSent.length).toBeGreaterThan(0);
          expect(
            otherSent.map((message) => message.text).join('\n'),
          ).not.toContain(archived.candidate.title);
          for (const session of archived.candidate.sessions)
            for (const block of session.blocks)
              for (const activity of block.activities)
                expect(
                  otherSent.map((message) => message.text).join('\n'),
                ).not.toContain(activity.name);
          expect(
            await prisma.workoutPlan.count({ where: { userId: id } }),
          ).toBe(1);
          expect(await prisma.aIUsage.count({ where: { userId: id } })).toBe(1);
          expect(archived.job.status).toBe('FAILED');
        } finally {
          await aiWorker.beforeApplicationShutdown();
          await automationWorker.beforeApplicationShutdown();
          await prisma.workerHeartbeat.deleteMany({
            where: { instanceId: instance },
          });
          // Outbox observability events carry metadata.outboxEventId, not aiJobId.
          // Resolve each event through an owned synthetic aggregate before deleting.
          const syntheticUserIds = [id, other];
          const syntheticConversations = await prisma.conversation.findMany({
            where: { userId: { in: syntheticUserIds } },
            select: { id: true },
          });
          const syntheticMessages = await prisma.message.findMany({
            where: {
              conversationId: {
                in: syntheticConversations.map(
                  (conversation) => conversation.id,
                ),
              },
            },
            select: { id: true },
          });
          const syntheticScheduled = await prisma.scheduledMessage.findMany({
            where: { userId: { in: syntheticUserIds } },
            select: { id: true },
          });
          const syntheticCoach = await prisma.coachMessage.findMany({
            where: { userId: { in: syntheticUserIds } },
            select: { id: true },
          });
          const syntheticAggregateIds = [
            ...syntheticUserIds,
            input.generation.aiJobId,
            persisted.aggregate.id,
            ...syntheticConversations.map((conversation) => conversation.id),
            ...syntheticMessages.map((message) => message.id),
            ...syntheticScheduled.map((message) => message.id),
            ...syntheticCoach.map((message) => message.id),
          ];
          const syntheticOutbox = await prisma.outboxEvent.findMany({
            where: {
              OR: [
                { aggregateId: { in: syntheticAggregateIds } },
                { payload: { path: ['userId'], equals: id } },
                { payload: { path: ['userId'], equals: other } },
              ],
            },
            select: { id: true },
          });
          const ownedSystemEventsWhere = {
            OR: [
              { metadata: { path: ['instanceId'], equals: instance } },
              {
                metadata: {
                  path: ['aiJobId'],
                  equals: input.generation.aiJobId,
                },
              },
              ...syntheticOutbox.map((event) => ({
                metadata: { path: ['outboxEventId'], equals: event.id },
              })),
            ],
          };
          await prisma.systemEvent.deleteMany({
            where: ownedSystemEventsWhere,
          });
          expect(
            await prisma.systemEvent.count({ where: ownedSystemEventsWhere }),
          ).toBe(0);
        }
      },
      60000,
    );
    it.each(
      contracts.flatMap((contract) =>
        (
          [
            'ACTIVE',
            'PENDING_PAYMENT',
            'CANCELED',
            'EXPIRED',
            'PAST_DUE',
          ] as const
        ).map((status) => ({ contract, status })),
      ),
    )(
      'enforces real $contract.type $contract.version / $status without financial mutations',
      async ({ contract, status }) => {
        const input = await pending();
        const id = input.ownership.userId;
        const subscription = await subscribe(id, contract, status);
        const access = new SubscriptionAccessService(db);
        const entitlements = new EntitlementsService(db, access);
        const reservations = new ReservationService(db, entitlements);
        const lifecycle = new SubscriptionLifecycleService(
          db,
          {} as never,
          {} as never,
          access,
        );
        // Replace the old persistence-only reservation fixture with real commercial admission.
        await prisma.usageEvent.deleteMany({ where: { userId: id } });
        await prisma.usageBucket.deleteMany({ where: { userId: id } });
        const reserve = () =>
          reservations.reserveCommercialUsage({
            userId: id,
            aiJobId: input.generation.aiJobId,
            entitlementCode: WORKOUT_PLAN_GENERATION,
          });
        expect(await lifecycle.authorizeOrNotify(id, 'synthetic-request')).toBe(
          status === 'ACTIVE',
        );
        const conversation = await prisma.conversation.create({
          data: {
            userId: id,
            phoneNumber: `+1202555${String(serial).padStart(4, '0')}`,
          },
        });
        const source = await prisma.message.create({
          data: {
            conversationId: conversation.id,
            direction: 'INBOUND',
            type: 'TEXT',
            content: 'meu treino',
            timestamp: new Date(),
          },
        });
        const rule = await prisma.automationRule.upsert({
          where: { code: AUTOMATION_RULE_CODES.DAILY_COACH },
          update: {},
          create: {
            code: AUTOMATION_RULE_CODES.DAILY_COACH,
            name: 'Local delivery test',
          },
        });
        await prisma.userAutomationPreference.create({ data: { userId: id } });
        const scheduled = await prisma.scheduledMessage.create({
          data: {
            userId: id,
            conversationId: conversation.id,
            automationRuleId: rule.id,
            scheduledFor: new Date(0),
            content: 'Resposta sintética autorizada',
            context: {
              source: 'WHATSAPP_COACH_COMMAND',
              sourceMessageId: source.id,
            },
          },
        });
        const transport = jest
          .fn()
          .mockResolvedValue({ externalMessageId: `synthetic-${id}` });
        const automation = new AutomationService(
          db,
          {} as never,
          {} as never,
          { sendText: transport } as unknown as EvolutionGateway,
          access,
          new EventBusService(db),
          {} as never,
          {} as never,
          {} as never,
        );
        const delivered = await automation.sendScheduledMessage(scheduled.id);
        expect(delivered.status).toBe(
          status === 'ACTIVE' ? 'SENT' : 'CANCELED',
        );
        expect(transport).toHaveBeenCalledTimes(status === 'ACTIVE' ? 1 : 0);
        await automation.sendScheduledMessage(scheduled.id);
        expect(transport).toHaveBeenCalledTimes(status === 'ACTIVE' ? 1 : 0);
        if (status === 'ACTIVE') {
          const first = await reserve();
          expect(await reserve()).toEqual(first);
          expect(
            await new UsageService(db, entitlements).commercialBalance(
              id,
              WORKOUT_PLAN_GENERATION,
            ),
          ).toMatchObject({
            limit: contract.unlimited ? null : contract.limit,
            reserved: contract.unlimited ? 0 : 1,
            used: 0,
          });
          await service.persist(input);
          await service.persist(input);
          expect((await reader.read(id, true)).status).toBe('AVAILABLE');
          expect(
            await prisma.workoutPlan.count({ where: { userId: id } }),
          ).toBe(1);
          expect(await prisma.usageEvent.count({ where: { userId: id } })).toBe(
            contract.unlimited ? 0 : 1,
          );
          expect(
            await new UsageService(db, entitlements).commercialBalance(
              id,
              WORKOUT_PLAN_GENERATION,
            ),
          ).toMatchObject({
            limit: contract.unlimited ? null : contract.limit,
            reserved: 0,
            used: contract.unlimited ? 0 : 1,
          });
          // Exercise the persisted grant, rather than deriving a quota from plan type.
          const additional = contract.unlimited ? 8 : contract.limit;
          for (let n = 0; n < additional; n++) {
            const job = await prisma.aIJob.create({
              data: {
                userId: id,
                type: 'WORKOUT',
                status: 'PENDING',
                promptVersionId:
                  input.generation.output.generationMetadata.promptVersionId,
                operationKey: `${id}-commercial-${n}`,
              },
            });
            const next = () =>
              reservations.reserveCommercialUsage({
                userId: id,
                aiJobId: job.id,
                entitlementCode: WORKOUT_PLAN_GENERATION,
              });
            if (!contract.unlimited && n === additional - 1)
              await expect(next()).rejects.toThrow();
            else {
              const reserved = await next();
              expect(await next()).toEqual(reserved);
            }
          }
          expect(await prisma.usageEvent.count({ where: { userId: id } })).toBe(
            contract.unlimited ? 0 : contract.limit,
          );
        } else {
          await expect(reserve()).rejects.toThrow();
          expect(await prisma.usageEvent.count({ where: { userId: id } })).toBe(
            0,
          );
          expect(
            await prisma.workoutPlan.count({ where: { userId: id } }),
          ).toBe(0);
        }
        expect(
          await prisma.subscription.findUniqueOrThrow({
            where: { id: subscription.id },
          }),
        ).toEqual(subscription);
        expect(
          await prisma.invoice.count({
            where: { subscriptionId: subscription.id },
          }),
        ).toBe(0);
      },
    );
    it('recovers expired synthetic job leases on the production AI worker while preserving active leases', async () => {
      const expired = await pending();
      const active = await pending();
      const at = new Date();
      await prisma.aIJob.update({
        where: { id: expired.generation.aiJobId },
        data: { leaseExpiresAt: new Date(at.getTime() - 1) },
      });
      await prisma.aIJob.update({
        where: { id: active.generation.aiJobId },
        data: { leaseExpiresAt: new Date(at.getTime() + 600000) },
      });
      const settings = new ConfigService({
        WORKER_ROLE: 'AI',
        WORKER_POLL_MS: '250',
        AI_RECOVERY_INTERVAL_MS: '1000',
      });
      const events = new EventService(db);
      const registry = new EventHandlerRegistry();
      const dispatcher = new OutboxDispatcherService(
        new OutboxService(db, settings, events, new AuditService(db)),
        registry,
      );
      const recovery = new AIRecoveryService(
        db,
        new UsageService(db, {} as never),
        events,
        ai,
      );
      const instance = `weekly-offline-recovery-${expired.ownership.userId}`;
      const worker = new AIWorkerService(
        dispatcher,
        settings,
        new WorkerHeartbeatService(db, events),
        new WorkerIdentityService(
          new ConfigService({ WORKER_INSTANCE_ID: instance }),
        ),
        recovery,
      );
      try {
        await worker.onApplicationBootstrap();
        expect(
          await prisma.aIJob.findUniqueOrThrow({
            where: { id: expired.generation.aiJobId },
          }),
        ).toMatchObject({ status: 'FAILED', leaseExpiresAt: null });
        expect(
          await prisma.usageEvent.findFirstOrThrow({
            where: { aiJobId: expired.generation.aiJobId },
          }),
        ).toMatchObject({ status: 'REVERSED' });
        expect(
          await prisma.aIJob.findUniqueOrThrow({
            where: { id: active.generation.aiJobId },
          }),
        ).toMatchObject({ status: 'PROCESSING' });
        // Real periodic tick, rather than invoking recovery directly.
        const recover = jest.spyOn(recovery, 'recover');
        await new Promise((resolve) => setTimeout(resolve, 1250));
        expect(recover).toHaveBeenCalled();
        expect(
          await prisma.workoutPlan.count({
            where: { userId: expired.ownership.userId },
          }),
        ).toBe(0);
      } finally {
        await worker.beforeApplicationShutdown();
        await prisma.workerHeartbeat.deleteMany({
          where: { instanceId: instance },
        });
        await prisma.systemEvent.deleteMany({
          where: {
            OR: [
              { metadata: { path: ['instanceId'], equals: instance } },
              {
                metadata: {
                  path: ['aiJobId'],
                  equals: expired.generation.aiJobId,
                },
              },
              {
                metadata: {
                  path: ['aiJobId'],
                  equals: active.generation.aiJobId,
                },
              },
            ],
          },
        });
      }
    }, 20000);
    it('periodically admits a durable pending continuation once and signals exhausted delivery without provider calls', async () => {
      const input = await pending();
      const id = input.ownership.userId;
      const state = {
        revision: 'workout-v9-background-v1',
        requestInput: '{}',
        executionContext: JSON.stringify({
          applicationInput: {
            ownership: input.ownership,
            generationInput: {
              userId: id,
              referenceDate: new Date().toISOString(),
              currentRequest: { requestId: `${id}-request` },
              snapshot: routingSnapshot(),
              recognizedContext: null,
              decision: null,
            },
          },
        }),
        deadlineAt: new Date(Date.now() + 600000).toISOString(),
        attempts: [],
        repairInput: null,
        initialValidated: false,
        accountingIssue: null,
      };
      await prisma.aIJob.update({
        where: { id: input.generation.aiJobId },
        data: {
          status: 'PENDING',
          startedAt: null,
          result: { durableTextOperation: state },
        },
      });
      const settings = new ConfigService({
        WORKER_ROLE: 'AI',
        WORKER_POLL_MS: '60000',
      });
      const events = new EventService(db);
      const outbox = new OutboxService(
        db,
        settings,
        events,
        new AuditService(db),
      );
      const dispatcher = new OutboxDispatcherService(
        outbox,
        new EventHandlerRegistry(),
      );
      const recovery = new AIRecoveryService(
        db,
        new UsageService(db, {} as never),
        events,
        ai,
      );
      const instance = `weekly-offline-pending-${id}`;
      const heartbeat = new WorkerHeartbeatService(db, events);
      const identity = new WorkerIdentityService(
        new ConfigService({ WORKER_INSTANCE_ID: instance }),
      );
      const createWorker = () =>
        new AIWorkerService(
          dispatcher,
          settings,
          heartbeat,
          identity,
          recovery,
        );
      let worker = createWorker();
      try {
        // Bootstrap maintenance enqueues AFTER its initial drain; stop before consumption.
        await worker.onApplicationBootstrap();
        await worker.beforeApplicationShutdown();
        const event = await prisma.outboxEvent.findFirstOrThrow({
          where: {
            aggregateId: input.generation.aiJobId,
            eventType: INTERNAL_EVENT.WORKOUT_ASYNC_COMPLETION,
          },
        });
        expect(event.status).toBe('PENDING');
        await recovery.recover();
        expect(
          await prisma.outboxEvent.count({
            where: { aggregateId: input.generation.aiJobId },
          }),
        ).toBe(1);
        await prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: 'DEAD_LETTER', attempts: 10, failedAt: new Date() },
        });
        worker = createWorker();
        await worker.onApplicationBootstrap();
        expect(
          await prisma.aIJob.findUniqueOrThrow({
            where: { id: input.generation.aiJobId },
          }),
        ).toMatchObject({ status: 'FAILED', leaseExpiresAt: null });
        expect(
          await prisma.usageEvent.findFirstOrThrow({
            where: { aiJobId: input.generation.aiJobId },
          }),
        ).toMatchObject({ status: 'REVERSED' });
        expect(
          (
            await prisma.outboxEvent.findUniqueOrThrow({
              where: { id: event.id },
            })
          ).status,
        ).toBe('DEAD_LETTER');
        expect(await prisma.workoutPlan.count({ where: { userId: id } })).toBe(
          0,
        );
      } finally {
        await worker.beforeApplicationShutdown();
        await prisma.outboxEvent.deleteMany({
          where: { aggregateId: input.generation.aiJobId },
        });
        await prisma.workerHeartbeat.deleteMany({
          where: { instanceId: instance },
        });
        await prisma.systemEvent.deleteMany({
          where: {
            OR: [
              { metadata: { path: ['instanceId'], equals: instance } },
              {
                metadata: {
                  path: ['aiJobId'],
                  equals: input.generation.aiJobId,
                },
              },
            ],
          },
        });
      }
    });
    it('replays the same operation without duplicate plans, usage, events or exercises', async () => {
      const input = await pending();
      const first = await service.persist(input);
      const counts = async () => [
        await prisma.workoutPlan.count(),
        await prisma.workoutExercise.count(),
        await prisma.aIUsage.count(),
        await prisma.outboxEvent.count(),
      ];
      const before = await counts();
      const replay = await service.persist(input);
      expect(replay.persistence).toBe('REUSED');
      expect(replay.aggregate.id).toBe(first.aggregate.id);
      expect(await counts()).toEqual(before);
    });
    it('rolls back plan, child rows and audit if job completion fails', async () => {
      const input = await pending();
      jest
        .spyOn(ai, 'completeJobInTransaction')
        .mockRejectedValueOnce(new Error('INJECTED_COMPLETION_FAILURE'));
      await expect(service.persist(input)).rejects.toThrow(
        'INJECTED_COMPLETION_FAILURE',
      );
      expect(
        await prisma.workoutPlan.count({
          where: { userId: input.ownership.userId },
        }),
      ).toBe(0);
      expect(
        await prisma.aIUsage.count({
          where: { aiJobId: input.generation.aiJobId },
        }),
      ).toBe(0);
      expect(
        (
          await prisma.aIJob.findUniqueOrThrow({
            where: { id: input.generation.aiJobId },
          })
        ).status,
      ).toBe('PROCESSING');
      expect(
        await prisma.usageBucket.findFirst({
          where: { userId: input.ownership.userId },
        }),
      ).toMatchObject({ used: 0, reserved: 1 });
    });
    it('serializes concurrent persistence per user and reuses the unique AIJob plan', async () => {
      const input = await pending();
      const results = await Promise.all([
        service.persist(input),
        service.persist(input),
      ]);
      expect(results.map((r) => r.persistence).sort()).toEqual([
        'CREATED',
        'REUSED',
      ]);
      expect(
        await prisma.workoutPlan.count({
          where: { aiJobId: input.generation.aiJobId },
        }),
      ).toBe(1);
      expect(
        await prisma.aIUsage.count({
          where: { aiJobId: input.generation.aiJobId },
        }),
      ).toBe(1);
    });
    it('rejects foreign ownership without persisting effects', async () => {
      const a = await pending(),
        b = await pending();
      await expect(
        service.persist({ ...a, ownership: b.ownership }),
      ).rejects.toThrow();
      expect(
        await prisma.workoutPlan.count({
          where: { aiJobId: a.generation.aiJobId },
        }),
      ).toBe(0);
    });
  },
);
