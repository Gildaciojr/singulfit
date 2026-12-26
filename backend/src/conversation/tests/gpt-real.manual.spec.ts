/**
 * Manual check: four ordinary customers, one per modality, real GPT and a
 * simulated WhatsApp. Runs only when GPT_REAL_DATABASE_URL points to a
 * throwaway database. Messages and timings go to .tmp/gpt-real/.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '../../app.module';
import { WorkoutAsyncCompletionService } from '../../automation/workout-async-completion.service';
import { PrismaService } from '../../prisma/prisma.service';
import { EvolutionInboundWorkerService } from '../../evolution/evolution-inbound-worker.service';
import { EvolutionOutboundRecoveryService } from '../../evolution/evolution-outbound-recovery.service';
import { IntegrationEventHandlersService } from '../../event-bus/integration-event-handlers.service';

const url = process.env.GPT_REAL_DATABASE_URL;
const manual = url ? describe : describe.skip;
const root = join(__dirname, '../../..');
const out = join(root, '.tmp/gpt-real');
const MAX_PROVIDER_CALLS = 10;

const CASES = [
  {
    key: 'ACADEMIA',
    request: 'Monte meu treino de academia',
    goal: 'MUSCLE_GAIN',
    modality: 'GYM_STRENGTH',
    experience: 'INTERMEDIATE',
    minutes: 45,
  },
  {
    key: 'CORRIDA',
    request: 'Quero um treino para correr na rua',
    goal: 'WEIGHT_LOSS',
    modality: 'RUNNING',
    experience: 'BEGINNER',
    minutes: 30,
    distanceKm: 2,
  },
  {
    key: 'CROSSFIT',
    request: 'Monte um treino de CrossFit para mim, sem equipamento',
    goal: 'WEIGHT_LOSS',
    modality: 'CROSSFIT',
    experience: 'BEGINNER',
    minutes: 30,
  },
  {
    key: 'CASA',
    request: 'Monte meu treino em casa sem equipamento',
    goal: 'WEIGHT_LOSS',
    modality: 'HOME_WORKOUT',
    experience: 'BEGINNER',
    minutes: 20,
  },
] as const;

function apiKey(): string {
  const file = join(root, '.env.gpt-local');
  const line = existsSync(file)
    ? readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .find((l) => l.startsWith('OPENAI_API_KEY='))
    : undefined;
  const key = (line?.slice('OPENAI_API_KEY='.length) ?? '')
    .trim()
    .replace(/^["']|["']$/g, '');
  return key || (process.env.OPENAI_API_KEY ?? '');
}

manual('four modalities with real GPT', () => {
  const report: Record<string, unknown>[] = [];
  let calls = 0;
  const realFetch = global.fetch;
  // Rejected drafts are kept so a failure can be replayed offline, without
  // new provider calls. Only synthetic data goes through this spec.
  const warnings: unknown[] = [];
  let captured = 0;
  const keep = (name: string, value: string) =>
    writeFileSync(join(out, name), value, 'utf8');
  const usage: { model: unknown; input: unknown; output: unknown }[] = [];

  beforeAll(() => {
    mkdirSync(out, { recursive: true });
    global.fetch = (async (input: any, init?: any) => {
      const address = String(input?.url ?? input);
      if (!address.startsWith('https://api.openai.com/'))
        throw new Error(`blocked outbound call: ${address}`);
      if (init?.method === 'POST' && !address.endsWith('/cancel')) {
        calls += 1;
        if (calls > MAX_PROVIDER_CALLS)
          throw new Error('provider call ceiling');
      }
      const response = await realFetch(input, init);
      const body: any = await response
        .clone()
        .json()
        .catch(() => null);
      if (init?.method === 'POST' && typeof init.body === 'string')
        keep(`request-${calls}.json`, init.body);
      if (body?.status === 'completed')
        keep(`response-${++captured}.json`, JSON.stringify(body));
      if (body?.status === 'completed' && body.usage)
        usage.push({
          model: body.model,
          input: body.usage.input_tokens,
          output: body.usage.output_tokens,
        });
      if (!response.ok)
        process.stdout.write(
          `OPENAI HTTP ${response.status} ${body?.error?.code ?? ''}\n`,
        );
      return response;
    }) as typeof fetch;
  });
  afterAll(() => {
    global.fetch = realFetch;
    keep('avisos.json', JSON.stringify(warnings, null, 2));
    writeFileSync(
      join(out, 'resumo.json'),
      JSON.stringify({ providerCalls: calls, usage, report }, null, 2),
    );
  });

  it.each(CASES)(
    '$key',
    async (scenario) => {
      const userId = randomUUID();
      const values: Record<string, string> = {
        DATABASE_URL: url!,
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: 'synthetic-access-secret-synthetic-access',
        JWT_REFRESH_SECRET: 'synthetic-refresh-secret-synthetic-refresh',
        CONVERSATION_RUNTIME_MODE: 'INTERNAL',
        CONVERSATION_RUNTIME_KILL_SWITCH: 'false',
        CONVERSATION_RUNTIME_CANARY_PERCENTAGE: '0',
        CONVERSATION_RUNTIME_INTERNAL_USER_IDS: randomUUID(),
        PROFILE_ACQUISITION_MODE: 'PRODUCTIVE',
        OPENAI_API_KEY: apiKey(),
        OPENAI_MODEL_TEXT: 'gpt-5.4',
        OPENAI_WORKOUT_MODEL: 'gpt-5.4',
        OPENAI_MODEL_VISION: 'gpt-5.4',
        OPENAI_LOCAL_CANARY_MODE: '',
        OPENAI_LOCAL_CANARY_LEDGER: '',
        // Usage accounting needs a price; these are list prices for gpt-5.4.
        OPENAI_TEXT_INPUT_COST_PER_1M_USD: '2.50',
        OPENAI_TEXT_OUTPUT_COST_PER_1M_USD: '15.00',
        OPENAI_WORKOUT_INPUT_COST_PER_1M_USD: '2.50',
        OPENAI_WORKOUT_OUTPUT_COST_PER_1M_USD: '15.00',
        WORKOUT_V15_ROLLOUT_MODE: 'ALLOWLIST',
        WORKOUT_V15_ALLOWED_USER_IDS: userId,
        WORKOUT_V15_FALLBACK_TO_V12: 'false',
      };
      expect(values.OPENAI_API_KEY).not.toBe('');
      Object.assign(process.env, values);
      const record = (...entry: unknown[]) => void warnings.push(entry);
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .setLogger({ log: () => undefined, warn: record, error: record })
        .overrideProvider(ConfigService)
        .useValue({
          get: (key: string, fallback?: unknown) =>
            values[key] ?? process.env[key] ?? fallback,
          getOrThrow: (key: string) => values[key] ?? process.env[key],
        })
        .overrideProvider(EvolutionInboundWorkerService)
        .useValue({})
        .overrideProvider(EvolutionOutboundRecoveryService)
        .useValue({})
        .compile();
      await module.init();
      const db = module.get(PrismaService);
      try {
        const plan = await db.plan.upsert({
          where: {
            type_contractVersion: {
              type: 'BASIC',
              contractVersion: 'synthetic-gpt-real',
            },
          },
          update: {},
          create: {
            type: 'BASIC',
            contractVersion: 'synthetic-gpt-real',
            name: 'Synthetic',
            price: 1,
            imageLimit: 10,
          },
        });
        const entitlement = await db.entitlementDefinition.upsert({
          where: { code: 'WORKOUT_PLAN_GENERATION' },
          update: {},
          create: { code: 'WORKOUT_PLAN_GENERATION', name: 'Treinos' },
        });
        await db.planEntitlement.upsert({
          where: {
            planId_entitlementId: {
              planId: plan.id,
              entitlementId: entitlement.id,
            },
          },
          update: {},
          create: {
            planId: plan.id,
            entitlementId: entitlement.id,
            value: 100,
            unlimited: true,
          },
        });
        const phone = `+5511${Math.floor(1e8 + Math.random() * 8e8)}`;
        await db.user.create({
          data: {
            id: userId,
            email: `${userId}@synthetic.test`,
            name: 'Sintético',
            passwordHash: 'x',
            phone,
            onboardingCompleted: true,
            isActive: true,
          } as any,
        });
        await db.subscription.create({
          data: {
            userId,
            planId: plan.id,
            status: 'ACTIVE',
            amount: 1,
            currentPeriodStart: new Date(Date.now() - 86_400_000),
            currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
          } as any,
        });
        const conversation = await db.conversation.create({
          data: { userId, phoneNumber: phone } as any,
        });
        await db.fitnessProfile.create({
          data: {
            userId,
            gender: 'MALE',
            birthDate: new Date('1990-05-10'),
            heightCm: 178,
            currentWeightKg: 80,
            targetWeightKg: 76,
            activityLevel: 'MODERATE',
            goal: scenario.goal,
          } as any,
        });
        const at = new Date(Date.now() - 86_400_000);
        const rows: [string, string, Record<string, unknown>][] = [
          ['TRAINING_MODALITY', 'TEXT', { textValue: scenario.modality }],
          ['TRAINING_EXPERIENCE', 'TEXT', { textValue: scenario.experience }],
          ['PHYSICAL_LIMITATIONS', 'TEXT_LIST', { textListValue: [] }],
          ['WEEKLY_FREQUENCY', 'INTEGER', { integerValue: 2 }],
          [
            'SESSION_DURATION_MINUTES',
            'INTEGER',
            { integerValue: scenario.minutes },
          ],
          [
            'AVAILABLE_TRAINING_DAYS',
            'TEXT_LIST',
            { textListValue: ['MONDAY', 'THURSDAY'] },
          ],
        ];
        if ('distanceKm' in scenario)
          rows.push([
            'CURRENT_RUNNING_DISTANCE',
            'INTEGER',
            { integerValue: 2000 },
          ]);
        for (const [field, valueType, value] of rows)
          await db.coachProfileFieldValue.create({
            data: {
              userId,
              field,
              valueType,
              ...value,
              status: 'CONFIRMED',
              source: 'USER_REPORTED',
              confirmationState: 'CONFIRMED',
              confirmedAt: at,
              definitionVersion: 1,
              referenceDate: at,
              operationKey: `seed:${userId}:${field}`,
            } as any,
          });
        const message = await db.message.create({
          data: {
            conversationId: conversation.id,
            direction: 'INBOUND',
            type: 'TEXT',
            content: scenario.request,
            externalMessageId: randomUUID(),
            timestamp: new Date(),
          } as any,
        });
        const handlers = module.get(IntegrationEventHandlersService) as any;
        const started = Date.now();
        const errors: string[] = [];
        // Same inbound message every time: the durable job is polled, never
        // requested again. This also checks that nothing is sent twice.
        let done = 0;
        for (let i = 0; i < 20 && done < 2; i += 1) {
          try {
            await handlers.processCoachOnboardingText({
              payload: { userId, messageId: message.id },
              createdAt: new Date(),
            });
            done += 1;
          } catch (error: any) {
            errors.push(`${error.constructor.name}: ${error.message}`);
            await new Promise((resolve) => setTimeout(resolve, 10_000));
          }
        }
        // What the background worker does: finish the generation (including
        // the single automatic repair) and queue the workout for WhatsApp.
        const completion = module.get(WorkoutAsyncCompletionService, {
          strict: false,
        });
        for (const job of await db.aIJob.findMany({ where: { userId } })) {
          for (let i = 0; i < 120; i += 1) {
            try {
              // The worker retries after the lease expires; do not wait for it.
              await db.aIJob.updateMany({
                where: { id: job.id, status: 'PROCESSING' },
                data: { leaseExpiresAt: new Date(0) },
              });
              await completion.complete({ aggregateId: job.id } as any);
              await completion.complete({ aggregateId: job.id } as any);
              break;
            } catch (error: any) {
              if (error.constructor.name !== 'DurableTextPendingError') {
                errors.push(`${error.constructor.name}: ${error.message}`);
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 5_000));
            }
          }
        }
        const scheduled = await db.scheduledMessage.findMany({
          where: { userId },
          orderBy: { createdAt: 'asc' },
        });
        const outbound = await db.outboundMessage.findMany({
          where: { userId },
          orderBy: { createdAt: 'asc' },
        });
        const jobs = await db.aIJob.findMany({ where: { userId } });
        const texts = [...outbound, ...scheduled].map((row) => row.content);
        writeFileSync(
          join(out, `${scenario.key}.txt`),
          texts.join('\n\n----- próxima mensagem -----\n\n'),
          'utf8',
        );
        const all = texts.join('\n');
        report.push({
          caso: scenario.key,
          pedido: scenario.request,
          minutosPedidos: scenario.minutes,
          temposNoTexto: all.match(/~\d+ ?min\d*/g) ?? [],
          mensagens: texts.length,
          repetidas: texts.length - new Set(texts).size,
          segundos: Math.round((Date.now() - started) / 1000),
          jobs: jobs.map((job: any) => ({
            status: job.status,
            error: job.errorMessage ?? job.errorCode ?? job.error ?? null,
          })),
          erros: errors.slice(0, 5),
          treinoEntregue: all.includes('📅'),
        });
        expect(all).toContain('📅');
      } finally {
        await module.close();
      }
    },
    900_000,
  );
});
