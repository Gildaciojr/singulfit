import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AIService } from '../../ai/ai.service';
import { AIUsageService } from '../../ai/ai-usage.service';
import { UsageService } from '../../usage/usage.service';
import { EventBusService } from '../../event-bus/event-bus.service';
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

const url = process.env.SINGULFIT_WORKOUT_V13_DATABASE_URL;
if (
  url &&
  (process.env.SINGULFIT_WORKOUT_V13_ISOLATION !==
    'OWNED_LOOPBACK_DISPOSABLE' ||
    !/^postgresql:\/\/sf_canary_local:[a-f0-9]+@127\.0\.0\.1:55466\/sf_workout_v13_offline\?schema=public$/u.test(
      url,
    ))
)
  throw new Error(
    'V13 integration requires its exclusive local disposable database',
  );

(url ? describe : describe.skip)(
  'V13 PostgreSQL real persistence, authored provider output, no network',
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
      expect(v.version).toContain('PostgreSQL 16.15');
      expect(v.directory.replace(/\\/gu, '/')).toMatch(
        /\/singulfit-canary-pg16-20261016\/pgdata$/u,
      );
      expect(v).toMatchObject({
        database: 'sf_workout_v13_offline',
        role: 'sf_canary_local',
        port: 55466,
        listen: '127.0.0.1',
        external: 0,
      });
      expect(
        await prisma.user.count({
          where: { id: { not: { startsWith: 'v13-offline-' } } },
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
      ownedUsers.length = 0;
    });
    afterAll(() => prisma.$disconnect());
    async function pending(version = 13): Promise<PersistWorkoutPlanV2Input> {
      if (!verified) throw new Error('Isolation not verified');
      const id = `v13-offline-${++serial}`;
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
        version === 12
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
      const context = homeIncidentContext();
      const strategy = new WorkoutPlanningStrategyService().build(
        context,
        version,
      );
      const original = homeIncidentCandidate();
      const candidate =
        version === 12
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
        candidateOutput: JSON.stringify(candidate),
        model: 'offline-authored-not-provider',
        ...(version >= 13 ? { executionSafetyPolicy: 'EXECUTABLE_V13' } : {}),
      };
      return {
        ownership: { userId: id, profileId: profile.id },
        calendarWeekdays: ['MONDAY', 'WEDNESDAY', 'FRIDAY'],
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
    it.each([12, 13])(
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
