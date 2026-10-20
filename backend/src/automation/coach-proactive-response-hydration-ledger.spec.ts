import type { EventBusService } from '../event-bus/event-bus.service';
import { NutritionIntakeLedgerService } from '../nutrition/nutrition-intake-ledger.service';
import type { PrismaService } from '../prisma/prisma.service';
import { CoachProactiveResponseService } from './coach-proactive-response.service';

interface StoredIntake {
  id: string;
  userId: string;
  kind: string;
  volumeMl: number | null;
  occurredAt: Date;
  reportedAt: Date;
  voidedAt: Date | null;
  sourceMessageId: string;
}

describe('CoachProactiveResponseService hydration ledger', () => {
  it.each([
    ['já bebi 1,5 litros hoje', 'WATER_TOTAL', 1500, 1500],
    ['Já tomei 3 copos de 300ml', 'WATER_TOTAL', 900, 900],
    ['bebi 500ml', 'WATER_ADD', 500, 500],
    ['acho que tomei uns 900ml', 'WATER_ADD', 900, 900],
  ] as const)(
    'records the literal volume of %s in the intake ledger',
    async (content, kind, volumeMl, dayTotal) => {
      const s = createSubject({ content, goalMl: 2000 });

      await expect(
        s.service.capture({ userId: USER, messageId: MESSAGE }),
      ).resolves.toMatchObject({ handled: true, outcome: 'COMPLETED' });

      expect(s.intakes).toHaveLength(1);
      expect(s.intakes[0]).toMatchObject({
        kind,
        volumeMl,
        userId: USER,
        sourceMessageId: MESSAGE,
      });
      const upsert =
        s.transaction.nutritionIntakeRecord.upsert.mock.calls[0][0];
      expect(upsert.create.operationKey).toBe(`nutrition-intake-v1:${MESSAGE}`);
      expect(upsert.create.evidence).toMatchObject({
        provenance: 'USER_REPORTED',
        day: 'TODAY',
      });
      const response = s.response();
      expect(response).toContain(`Hoje: ${ml(dayTotal)} de 2.000 ml`);
      expect(response).toContain(`faltam ${ml(2000 - dayTotal)}`);
      expect(response).not.toMatch(/meta (?:de hidratação )?concluída/iu);
      expect(s.memory().content.hydrationIntake).toMatchObject({
        recordId: 'intake-1',
        kind,
        volumeMl,
        dayTotalMl: dayTotal,
        goalMl: 2000,
      });
      expect(s.coachContext().hydrationIntake).toMatchObject({ kind });
    },
  );

  it('adds an explicitly additional volume to an earlier total of the day', async () => {
    const s = createSubject({
      content: 'bebi mais 500ml agora',
      earlier: [{ kind: 'WATER_TOTAL', volumeMl: 1000 }],
    });

    await s.service.capture({ userId: USER, messageId: MESSAGE });

    expect(s.intakes[s.intakes.length - 1]).toMatchObject({
      kind: 'WATER_ADD',
      volumeMl: 500,
    });
    expect(s.response()).toContain('Registrei mais 500 ml de água.');
    expect(s.response()).toContain('Hoje: 1.500 ml.');
  });

  it('keeps only the categorical outcome when an unmarked volume follows an earlier report', async () => {
    const s = createSubject({
      content: 'bebi 500ml',
      earlier: [{ kind: 'WATER_TOTAL', volumeMl: 1000 }],
    });

    await expect(
      s.service.capture({ userId: USER, messageId: MESSAGE }),
    ).resolves.toMatchObject({ handled: true, outcome: 'COMPLETED' });

    expect(s.transaction.nutritionIntakeRecord.upsert).not.toHaveBeenCalled();
    expect(s.response()).not.toContain('Registrei');
    expect(s.memory().content.hydrationIntake).toBeUndefined();
  });

  it('records a partial report with its volume and keeps the partial guidance', async () => {
    const s = createSubject({ content: 'bebi pouca água hoje, uns 300 ml' });

    await expect(
      s.service.capture({ userId: USER, messageId: MESSAGE }),
    ).resolves.toMatchObject({ outcome: 'PARTIAL' });

    expect(s.intakes[0]).toMatchObject({ kind: 'WATER_TOTAL', volumeMl: 300 });
    expect(s.response()).toContain('pequenos goles');
    expect(s.response()).toContain('Hoje: 300 ml.');
  });

  it.each([
    ['sim', 'UNKNOWN'],
    ['não bebi 500ml ainda', null],
    ['vou beber 1 litro depois', 'DEFERRED'],
    ['bebi 500ml e depois mais 300ml', null],
    ['tomei 2 copos', null],
    ['ontem bebi 2 litros', 'COMPLETED'],
    ['já bati a meta de 2 litros', 'COMPLETED'],
  ] as const)(
    'never writes an uncertain volume from %s',
    async (content, outcome) => {
      const s = createSubject({ content });

      const result = await s.service.capture({
        userId: USER,
        messageId: MESSAGE,
      });

      if (outcome) expect(result).toMatchObject({ outcome });
      expect(s.transaction.nutritionIntakeRecord.upsert).not.toHaveBeenCalled();
    },
  );

  it('does not write water from a meal check-in', async () => {
    const s = createSubject({
      content: 'almocei e bebi 500ml',
      intent: 'LUNCH_CHECK',
    });

    await expect(
      s.service.capture({ userId: USER, messageId: MESSAGE }),
    ).resolves.toMatchObject({ outcome: 'COMPLETED' });

    expect(s.transaction.nutritionIntakeRecord.upsert).not.toHaveBeenCalled();
  });

  it('does not record anything for a replayed response', async () => {
    const s = createSubject({ content: 'já bebi 1 litro' });
    s.transaction.coachMessage.findUnique.mockResolvedValue({ id: 'replay' });

    await expect(
      s.service.capture({ userId: USER, messageId: MESSAGE }),
    ).resolves.toMatchObject({ duplicated: true });

    expect(s.transaction.nutritionIntakeRecord.upsert).not.toHaveBeenCalled();
  });

  it('keeps the legacy categorical behavior when no ledger is wired', async () => {
    const s = createSubject({ content: 'já bebi 1 litro', ledger: false });

    await expect(
      s.service.capture({ userId: USER, messageId: MESSAGE }),
    ).resolves.toMatchObject({ handled: true, outcome: 'COMPLETED' });

    expect(s.transaction.nutritionIntakeRecord.upsert).not.toHaveBeenCalled();
    expect(s.response()).not.toContain('Registrei');
  });
});

const USER = 'ordinary-user-id';
const MESSAGE = 'inbound-message-id';

function ml(value: number): string {
  return `${String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, '.')} ml`;
}

function createSubject(options: {
  content: string;
  intent?: string;
  goalMl?: number;
  earlier?: readonly { kind: string; volumeMl: number }[];
  ledger?: boolean;
}) {
  const timestamp = new Date('2026-08-19T18:15:00.000Z');
  const message = {
    id: MESSAGE,
    conversationId: 'conversation-id',
    content: options.content,
    timestamp,
    replyToExternalMessageId: 'outbound-wa-id',
    conversation: {
      userId: USER,
      user: {
        name: null,
        preferences: { timezone: 'America/Sao_Paulo' },
      },
    },
  };
  const intervention = {
    id: 'intervention-id',
    userId: USER,
    conversationId: 'conversation-id',
    content: 'Já bebeu água hoje?',
    scheduledFor: new Date('2026-08-19T18:00:00.000Z'),
    sentAt: new Date('2026-08-19T18:00:01.000Z'),
    responseOutcome: null,
    respondedAt: null,
    responseExpiresAt: new Date('2026-08-20T18:00:00.000Z'),
    responseMessageId: null,
    context: {
      source: 'COACH_PROACTIVE_V1',
      intent: options.intent ?? 'HYDRATION_CHECK',
    },
  };
  const intakes: StoredIntake[] = (options.earlier ?? []).map(
    (entry, index) => ({
      id: `earlier-${index}`,
      userId: USER,
      kind: entry.kind,
      volumeMl: entry.volumeMl,
      occurredAt: new Date('2026-08-19T14:00:00.000Z'),
      reportedAt: new Date('2026-08-19T14:00:00.000Z'),
      voidedAt: null,
      sourceMessageId: `earlier-message-${index}`,
    }),
  );
  const stored = intakes.length;
  const water = (where: {
    kind?: unknown;
    occurredAt?: { gte?: Date; lt?: Date };
  }) =>
    intakes.filter(
      (entry) =>
        (entry.kind === 'WATER_ADD' || entry.kind === 'WATER_TOTAL') &&
        (!where.occurredAt?.gte || entry.occurredAt >= where.occurredAt.gte) &&
        (!where.occurredAt?.lt || entry.occurredAt < where.occurredAt.lt),
    );
  const transaction = {
    $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
    message: {
      findFirst: jest.fn().mockResolvedValue({
        content: message.content,
        timestamp,
        replyToExternalMessageId: null,
        conversationId: message.conversationId,
        conversation: {
          user: { preferences: { timezone: 'America/Sao_Paulo' } },
        },
      }),
    },
    nutritionIntakeRecord: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn(
        (query: {
          where: {
            kind?: unknown;
            occurredAt?: { gte?: Date; lt?: Date };
          };
        }) =>
          Promise.resolve(
            query.where.kind === 'WATER_GOAL'
              ? options.goalMl
                ? { volumeMl: options.goalMl }
                : null
              : (water(query.where)[0] ?? null),
          ),
      ),
      findMany: jest.fn(
        (query: { where: { occurredAt?: { gte?: Date; lt?: Date } } }) =>
          Promise.resolve(water(query.where)),
      ),
      upsert: jest.fn(
        (query: {
          create: Omit<StoredIntake, 'id' | 'voidedAt'> & {
            operationKey: string;
            evidence: Record<string, unknown>;
          };
        }) => {
          const created: StoredIntake = {
            id: `intake-${intakes.length - stored + 1}`,
            userId: query.create.userId,
            kind: query.create.kind,
            volumeMl: query.create.volumeMl,
            occurredAt: query.create.occurredAt,
            reportedAt: query.create.reportedAt,
            voidedAt: null,
            sourceMessageId: query.create.sourceMessageId,
          };
          intakes.push(created);
          return Promise.resolve(created);
        },
      ),
    },
    scheduledMessage: {
      findUnique: jest.fn().mockResolvedValue(intervention),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({ id: 'response-scheduled-id' }),
    },
    conversationMemory: {
      upsert: jest.fn().mockResolvedValue({ id: 'memory-id' }),
    },
    coachMessage: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({ id: 'coach-message-id' }),
    },
    automationRule: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'daily-coach-rule-id', enabled: true }),
    },
  };
  const prisma = {
    message: { findFirst: jest.fn().mockResolvedValue(message) },
    outboundMessage: { findFirst: jest.fn().mockResolvedValue(null) },
    scheduledMessage: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(intervention),
    },
    coachProfileAcquisitionCycle: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    $transaction: jest.fn(
      (operation: (client: typeof transaction) => unknown) =>
        operation(transaction),
    ),
  };
  const eventBus = {
    publish: jest.fn().mockResolvedValue({ id: 'outbox-id' }),
  };
  const service = new CoachProactiveResponseService(
    prisma as unknown as PrismaService,
    eventBus as unknown as EventBusService,
    options.ledger === false
      ? undefined
      : new NutritionIntakeLedgerService(prisma as unknown as PrismaService),
  );
  return {
    service,
    transaction,
    intakes,
    response: (): string =>
      transaction.coachMessage.upsert.mock.calls[0][0].create.content,
    memory: (): { content: Record<string, unknown> } =>
      transaction.conversationMemory.upsert.mock.calls[0][0].create,
    coachContext: (): Record<string, unknown> =>
      transaction.coachMessage.upsert.mock.calls[0][0].create.context,
  };
}
