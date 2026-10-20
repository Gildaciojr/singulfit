import { Injectable } from '@nestjs/common';
import {
  Prisma,
  WorkoutSessionSource,
  WorkoutSessionStatus,
} from '@prisma/client';
import { CoachProactiveSchedulePolicy } from './coach-proactive-schedule.policy';

export interface RecordWorkoutSessionInput {
  readonly userId: string;
  readonly status: WorkoutSessionStatus;
  readonly source: WorkoutSessionSource;
  readonly occurredAt: Date;
  readonly reportedAt: Date;
  /** Stable per source event; conversation reports use `coach:<CoachMessage.idempotencyKey>`. */
  readonly operationKey: string;
  readonly sourceMessageId?: string | null;
  /** Workout reminder or completion question that carries the planned session. */
  readonly scheduledMessageId?: string | null;
}

export interface RecordWorkoutSessionResult {
  readonly id: string;
  readonly created: boolean;
}

/**
 * Ledger of workouts the user reported as done. Called inside the caller's
 * transaction so the log commits atomically with the conversation outcome.
 */
@Injectable()
export class WorkoutSessionLogService {
  private readonly clock = new CoachProactiveSchedulePolicy();

  async record(
    transaction: Prisma.TransactionClient,
    input: RecordWorkoutSessionInput,
  ): Promise<RecordWorkoutSessionResult> {
    if (!input.operationKey.trim())
      throw new Error('WORKOUT_SESSION_OPERATION_KEY_REQUIRED');
    await transaction.$queryRaw`
      WITH advisory_lock AS (
        SELECT pg_advisory_xact_lock(hashtext(${`workout-session:${input.userId}`}))
      )
      SELECT true AS "locked"
      FROM advisory_lock
    `;
    const replay = await transaction.workoutSessionLog.findUnique({
      where: { operationKey: input.operationKey },
      select: { id: true, userId: true },
    });
    if (replay) {
      if (replay.userId !== input.userId)
        throw new Error('WORKOUT_SESSION_OWNERSHIP_MISMATCH');
      return { id: replay.id, created: false };
    }
    const day = input.scheduledMessageId
      ? await this.plannedDay(
          transaction,
          input.userId,
          input.scheduledMessageId,
        )
      : null;
    if (day) {
      // The same planned session reported twice on one local day (reminder reply
      // plus completion question) is one workout.
      const user = await transaction.user.findUnique({
        where: { id: input.userId },
        select: { preferences: { select: { timezone: true } } },
      });
      const range = this.clock.localDayRange(
        input.occurredAt,
        this.clock.timezone(user?.preferences?.timezone),
      );
      const duplicate = await transaction.workoutSessionLog.findFirst({
        where: {
          userId: input.userId,
          workoutDayId: day.id,
          voidedAt: null,
          occurredAt: { gte: range.start, lt: range.end },
        },
        select: { id: true },
      });
      if (duplicate) return { id: duplicate.id, created: false };
    }
    // Partial sessions get no energy estimate: the planned total would overstate it.
    const estimate =
      day && input.status === WorkoutSessionStatus.COMPLETED ? day : null;
    const created = await transaction.workoutSessionLog.create({
      data: {
        userId: input.userId,
        workoutPlanId: day?.workoutPlanId ?? null,
        workoutDayId: day?.id ?? null,
        status: input.status,
        source: input.source,
        occurredAt: input.occurredAt,
        reportedAt: input.reportedAt,
        estimatedKcalMin: estimate?.estimatedKcalMin ?? null,
        estimatedKcalMax: estimate?.estimatedKcalMax ?? null,
        kcalBodyWeightKg: estimate?.kcalBodyWeightKg ?? null,
        kcalEstimateVersion: estimate?.kcalEstimateVersion ?? null,
        sourceMessageId: input.sourceMessageId ?? null,
        scheduledMessageId: input.scheduledMessageId ?? null,
        operationKey: input.operationKey,
      },
      select: { id: true },
    });
    return { id: created.id, created: true };
  }

  /** Resolves the planned session from the owned reminder context, if any. */
  private async plannedDay(
    transaction: Prisma.TransactionClient,
    userId: string,
    scheduledMessageId: string,
  ) {
    const reminder = await transaction.scheduledMessage.findFirst({
      where: { id: scheduledMessageId, userId },
      select: { context: true },
    });
    const context = reminder?.context;
    if (!context || typeof context !== 'object' || Array.isArray(context))
      return null;
    const workoutPlanId = context.workoutPlanId;
    const sequence = context.workoutSessionSequence;
    if (
      typeof workoutPlanId !== 'string' ||
      !workoutPlanId ||
      typeof sequence !== 'number' ||
      !Number.isInteger(sequence)
    )
      return null;
    return transaction.workoutDay.findFirst({
      where: {
        workoutPlanId,
        dayNumber: sequence,
        workoutPlan: { userId },
      },
      select: {
        id: true,
        workoutPlanId: true,
        estimatedKcalMin: true,
        estimatedKcalMax: true,
        kcalBodyWeightKg: true,
        kcalEstimateVersion: true,
      },
    });
  }
}
