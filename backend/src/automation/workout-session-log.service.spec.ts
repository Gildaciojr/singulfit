import { Prisma } from '@prisma/client';
import {
  WorkoutSessionLogService,
  type RecordWorkoutSessionInput,
} from './workout-session-log.service';

describe('WorkoutSessionLogService', () => {
  const plannedDay = {
    id: 'day-2',
    workoutPlanId: 'plan-id',
    estimatedKcalMin: 180,
    estimatedKcalMax: 260,
    kcalBodyWeightKg: new Prisma.Decimal(70),
    kcalEstimateVersion: 'workout-kcal:v1',
  };
  function subject(options?: {
    replay?: { id: string; userId: string } | null;
    reminderContext?: Prisma.JsonValue | null;
    day?: typeof plannedDay | null;
    duplicate?: { id: string } | null;
  }) {
    const transaction = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      workoutSessionLog: {
        findUnique: jest.fn().mockResolvedValue(options?.replay ?? null),
        findFirst: jest.fn().mockResolvedValue(options?.duplicate ?? null),
        create: jest.fn().mockResolvedValue({ id: 'log-id' }),
      },
      scheduledMessage: {
        findFirst: jest.fn().mockResolvedValue(
          options?.reminderContext === null
            ? null
            : {
                context: options?.reminderContext ?? {
                  workoutPlanId: 'plan-id',
                  workoutSessionSequence: 2,
                },
              },
        ),
      },
      workoutDay: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            options?.day === undefined ? plannedDay : options.day,
          ),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          preferences: { timezone: 'America/Sao_Paulo' },
        }),
      },
    };
    return {
      transaction,
      record: (input: Partial<RecordWorkoutSessionInput> = {}) =>
        new WorkoutSessionLogService().record(
          transaction as unknown as Prisma.TransactionClient,
          {
            userId: 'user-id',
            status: 'COMPLETED',
            source: 'PROACTIVE_REPLY',
            occurredAt: new Date('2026-10-21T22:00:00Z'), // 19h local
            reportedAt: new Date('2026-10-21T22:00:00Z'),
            operationKey: 'proactive:reminder-id',
            sourceMessageId: 'message-id',
            scheduledMessageId: 'reminder-id',
            ...input,
          },
        ),
    };
  }

  it('links the planned session from the owned reminder and copies its estimate', async () => {
    const s = subject();
    await expect(s.record()).resolves.toEqual({ id: 'log-id', created: true });
    expect(s.transaction.scheduledMessage.findFirst).toHaveBeenCalledWith({
      where: { id: 'reminder-id', userId: 'user-id' },
      select: { context: true },
    });
    expect(s.transaction.workoutDay.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workoutPlanId: 'plan-id',
          dayNumber: 2,
          workoutPlan: { userId: 'user-id' },
        },
      }),
    );
    expect(s.transaction.workoutSessionLog.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-id',
        workoutPlanId: 'plan-id',
        workoutDayId: 'day-2',
        status: 'COMPLETED',
        source: 'PROACTIVE_REPLY',
        occurredAt: new Date('2026-10-21T22:00:00Z'),
        reportedAt: new Date('2026-10-21T22:00:00Z'),
        estimatedKcalMin: 180,
        estimatedKcalMax: 260,
        kcalBodyWeightKg: plannedDay.kcalBodyWeightKg,
        kcalEstimateVersion: 'workout-kcal:v1',
        sourceMessageId: 'message-id',
        scheduledMessageId: 'reminder-id',
        operationKey: 'proactive:reminder-id',
      },
      select: { id: true },
    });
  });

  it('does not attach the planned energy estimate to a partial session', async () => {
    const s = subject();
    await s.record({ status: 'PARTIAL' });
    expect(s.transaction.workoutSessionLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PARTIAL',
          workoutDayId: 'day-2',
          estimatedKcalMin: null,
          estimatedKcalMax: null,
        }),
      }),
    );
  });

  it('is idempotent per operation key and fails closed on a foreign replay', async () => {
    const replay = subject({ replay: { id: 'old-log', userId: 'user-id' } });
    await expect(replay.record()).resolves.toEqual({
      id: 'old-log',
      created: false,
    });
    expect(replay.transaction.workoutSessionLog.create).not.toHaveBeenCalled();

    const foreign = subject({ replay: { id: 'old-log', userId: 'other' } });
    await expect(foreign.record()).rejects.toThrow(
      'WORKOUT_SESSION_OWNERSHIP_MISMATCH',
    );
  });

  it('counts the same planned session reported twice on one local day once', async () => {
    const s = subject({ duplicate: { id: 'first-log' } });
    await expect(
      s.record({ operationKey: 'coach:other', source: 'CONVERSATION_REPORT' }),
    ).resolves.toEqual({ id: 'first-log', created: false });
    expect(s.transaction.workoutSessionLog.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'user-id',
        workoutDayId: 'day-2',
        voidedAt: null,
        occurredAt: {
          gte: new Date('2026-10-21T03:00:00Z'),
          lt: new Date('2026-10-22T03:00:00Z'),
        },
      },
      select: { id: true },
    });
    expect(s.transaction.workoutSessionLog.create).not.toHaveBeenCalled();
  });

  it.each([
    ['without a reminder', { scheduledMessageId: null }, {}],
    ['for a reminder of another user', {}, { reminderContext: null }],
    [
      'for a reminder without a planned session',
      {},
      { reminderContext: { workoutPlanId: 'plan-id' } },
    ],
    ['when the planned day is not owned', {}, { day: null }],
  ] as const)(
    'records an unplanned session %s, without dedupe or estimate',
    async (_name, input, options) => {
      const s = subject(options);
      await s.record(input);
      expect(s.transaction.workoutSessionLog.findFirst).not.toHaveBeenCalled();
      expect(s.transaction.workoutSessionLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            workoutPlanId: null,
            workoutDayId: null,
            estimatedKcalMin: null,
          }),
        }),
      );
    },
  );

  it('rejects an empty operation key', async () => {
    await expect(subject().record({ operationKey: ' ' })).rejects.toThrow(
      'WORKOUT_SESSION_OPERATION_KEY_REQUIRED',
    );
  });
});
