/**
 * Drives the production message path (COACH_ONBOARDING_TEXT_RECEIVED handler)
 * on a real database, with two synthetic customers: one listed in
 * CONVERSATION_RUNTIME_INTERNAL_USER_IDS and one outside it. Only the model
 * provider and timers are simulated.
 */
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '../../app.module';
import { ProfileAcquisitionInternalRolloutService } from '../../context/profile-acquisition/profile-acquisition-internal-rollout.service';
import { PrismaService } from '../../prisma/prisma.service';
import { OpenAIGateway } from '../../ai/openai.gateway';
import { EvolutionInboundWorkerService } from '../../evolution/evolution-inbound-worker.service';
import { EvolutionOutboundRecoveryService } from '../../evolution/evolution-outbound-recovery.service';
import { IntegrationEventHandlersService } from '../../event-bus/integration-event-handlers.service';

export type Simulated = (input: {
  schema: string;
  payload: Record<string, any>;
}) => unknown;

/** A complete, inert interpreter answer; override what the sentence means. */
export function interpretation(extra: Record<string, unknown>) {
  return {
    action: 'MEAL_REPLY',
    day: 'TODAY',
    consumption: 'CONFIRMED',
    meal: 'UNKNOWN',
    description: null,
    hydrationGoal: false,
    reference: 'EXPLICIT',
    workoutEffect: 'NONE',
    workoutRequestQuote: null,
    response: null,
    unrecordedIntakeQuotes: [],
    intake: null,
    ...extra,
  };
}

export async function turnHarness(
  url: string,
  options: {
    /** Production value is INTERNAL; PRIMARY puts the common user on the interpreted path. */
    mode?: 'INTERNAL' | 'PRIMARY';
  } = {},
) {
  const internalId = randomUUID();
  const commonId = randomUUID();
  let simulated: Simulated = () => null;
  const calls: { schema: string; text: unknown }[] = [];
  const values: Record<string, string> = {
    DATABASE_URL: url,
    JWT_ACCESS_SECRET: 'synthetic-access-secret-synthetic-access',
    JWT_REFRESH_SECRET: 'synthetic-refresh-secret-synthetic-refresh',
    CONVERSATION_RUNTIME_MODE: options.mode ?? 'INTERNAL',
    CONVERSATION_RUNTIME_KILL_SWITCH: 'false',
    CONVERSATION_RUNTIME_CANARY_PERCENTAGE: '0',
    CONVERSATION_RUNTIME_INTERNAL_USER_IDS: internalId,
    PROFILE_ACQUISITION_MODE: 'PRODUCTIVE',
  };
  Object.assign(process.env, values);
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ConfigService)
    .useValue({
      get: (key: string, fallback?: unknown) =>
        values[key] ?? process.env[key] ?? fallback,
      getOrThrow: (key: string) => values[key] ?? process.env[key],
    })
    .overrideProvider(OpenAIGateway)
    .useValue({
      createTextResponse: async (request: any) => {
        const { payload } = JSON.parse(request.input);
        const schema = request.jsonSchema?.name ?? 'text';
        calls.push({ schema, text: payload?.text });
        const output = simulated({ schema, payload });
        if (output === null || output === undefined)
          throw new Error(`no simulated answer for ${schema}`);
        return { outputText: JSON.stringify(output) };
      },
    })
    .overrideProvider(EvolutionInboundWorkerService)
    .useValue({})
    .overrideProvider(EvolutionOutboundRecoveryService)
    .useValue({})
    .compile();
  await module.init();
  const db = module.get(PrismaService);
  const handlers = module.get(IntegrationEventHandlersService) as any;
  const planData = {
    type: 'BASIC' as const,
    contractVersion: 'synthetic-turn-harness',
    name: 'Synthetic',
    price: 1,
    imageLimit: 10,
  };
  const plan = await db.plan.upsert({
    where: {
      type_contractVersion: {
        type: planData.type,
        contractVersion: planData.contractVersion,
      },
    },
    update: {},
    create: planData,
  });
  const conversations: Record<string, string> = {};
  for (const id of [internalId, commonId]) {
    const phone = `+5511${Math.floor(1e8 + Math.random() * 8e8)}`;
    await db.user.create({
      data: {
        id,
        email: `${id}@synthetic.test`,
        name: 'Sintético',
        passwordHash: 'x',
        phone,
        onboardingCompleted: true,
        isActive: true,
      } as any,
    });
    await db.subscription.create({
      data: {
        userId: id,
        planId: plan.id,
        status: 'ACTIVE',
        amount: 1,
        currentPeriodStart: new Date(Date.now() - 86_400_000),
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      } as any,
    });
    conversations[id] = (
      await db.conversation.create({
        data: { userId: id, phoneNumber: phone } as any,
      })
    ).id;
  }
  const clock: Record<string, number> = {};

  /** One inbound turn; delivery of the queued answer is marked as sent. */
  async function say(
    userId: string,
    content: string,
    redeliverOf?: string,
    at = new Date(),
  ) {
    const messageId =
      redeliverOf ??
      (
        await db.message.create({
          data: {
            conversationId: conversations[userId],
            direction: 'INBOUND',
            type: 'TEXT',
            content,
            externalMessageId: randomUUID(),
            timestamp: at,
          } as any,
        })
      ).id;
    const before = calls.length;
    const seen = new Set((await answers(userId)).map((entry) => entry.id));
    await handlers.processCoachOnboardingText({
      payload: { userId, messageId },
      createdAt: new Date(),
    });
    const fresh = (await answers(userId)).filter(
      (entry) => !seen.has(entry.id),
    );
    for (const entry of fresh) await entry.sent();
    return {
      messageId,
      reply: fresh.map((entry) => entry.content).join(' | '),
      modelCalls: calls.slice(before).map((call) => call.schema),
    };
  }

  async function answers(userId: string) {
    const scheduled = await db.scheduledMessage.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    const outbound = await db.outboundMessage.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    const sent = () => {
      clock[userId] = Math.max(Date.now(), (clock[userId] ?? 0) + 1);
      return new Date(clock[userId]);
    };
    return [
      ...scheduled.map((row) => ({
        id: row.id,
        content: row.content,
        sent: async () => {
          await db.scheduledMessage.update({
            where: { id: row.id },
            data: {
              status: 'SENT',
              sentAt: sent(),
              externalMessageId: randomUUID(),
            },
          });
        },
      })),
      ...outbound.map((row) => ({
        id: row.id,
        content: row.content,
        sent: async () => {
          await db.outboundMessage.update({
            where: { id: row.id },
            data: {
              status: 'SENT',
              sentAt: sent(),
              externalMessageId: randomUUID(),
            },
          });
          // What the delivery worker does: the profile question is now "asked".
          await module
            .get(ProfileAcquisitionInternalRolloutService, { strict: false })
            .afterOutboundSent(row.id);
        },
      })),
    ];
  }

  /** A complete training profile, so requests reach the real planner. */
  async function seedTraining(userId: string) {
    await db.fitnessProfile.create({
      data: {
        userId,
        gender: 'MALE',
        birthDate: new Date('1990-05-10'),
        heightCm: 178,
        currentWeightKg: 80,
        targetWeightKg: 76,
        activityLevel: 'MODERATE',
        goal: 'WEIGHT_LOSS',
      },
    });
    const at = new Date(Date.now() - 86_400_000);
    const rows = [
      ['TRAINING_MODALITY', 'TEXT', { textValue: 'GYM_STRENGTH' }],
      ['TRAINING_EXPERIENCE', 'TEXT', { textValue: 'BEGINNER' }],
      ['PHYSICAL_LIMITATIONS', 'TEXT_LIST', { textListValue: [] }],
      ['WEEKLY_FREQUENCY', 'INTEGER', { integerValue: 3 }],
      ['SESSION_DURATION_MINUTES', 'INTEGER', { integerValue: 45 }],
      [
        'AVAILABLE_TRAINING_DAYS',
        'TEXT_LIST',
        { textListValue: ['MONDAY', 'WEDNESDAY', 'SATURDAY'] },
      ],
    ] as const;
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
  }

  return {
    seedTraining,
    db,
    module,
    internalId,
    commonId,
    say,
    calls,
    simulate: (next: Simulated) => {
      simulated = next;
    },
    close: () => module.close(),
  };
}
