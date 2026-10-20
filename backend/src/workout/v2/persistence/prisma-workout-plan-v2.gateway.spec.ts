import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../prisma/prisma.service';
import {
  PrismaWorkoutPlanV2Gateway,
  workoutDayEstimateColumns,
} from './prisma-workout-plan-v2.gateway';

describe('PrismaWorkoutPlanV2Gateway kcal support', () => {
  function weights(snapshot: number | null, profile: number | null) {
    const transaction = {
      progressSnapshot: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            snapshot === null
              ? null
              : { weightKg: new Prisma.Decimal(snapshot) },
          ),
      },
      fitnessProfile: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            profile === null
              ? null
              : { currentWeightKg: new Prisma.Decimal(profile) },
          ),
      },
    };
    return {
      transaction,
      read: () =>
        new PrismaWorkoutPlanV2Gateway({} as PrismaService).findBodyWeightKg(
          transaction as unknown as Prisma.TransactionClient,
          { userId: 'user-id', profileId: 'profile-id' },
        ),
    };
  }

  it.each([
    ['prefers the latest recorded weight', 71.4, 80, 71.4],
    ['falls back to the profile weight', null, 80, 80],
    ['ignores a zero snapshot', 0, 80, 80],
    ['returns null when nothing is known', null, null, null],
  ] as const)('%s', async (_name, snapshot, profile, expected) => {
    await expect(weights(snapshot, profile).read()).resolves.toBe(expected);
  });

  it('only reads weights owned by the user and profile', async () => {
    const subject = weights(70, 80);
    await subject.read();
    expect(subject.transaction.progressSnapshot.findFirst).toHaveBeenCalledWith(
      {
        where: { userId: 'user-id' },
        orderBy: { createdAt: 'desc' },
        select: { weightKg: true },
      },
    );
    expect(subject.transaction.fitnessProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'profile-id', userId: 'user-id' },
      select: { currentWeightKg: true },
    });
  });

  it('maps an estimate to WorkoutDay columns and nulls without one', () => {
    expect(
      workoutDayEstimateColumns({
        minutesMin: 40,
        minutesMax: 55,
        kcalMin: 180,
        kcalMax: 260,
        bodyWeightKg: 70.5,
        confidence: 'LOW',
        version: 'workout-kcal:v1',
      }),
    ).toEqual({
      estimatedMinutesMin: 40,
      estimatedMinutesMax: 55,
      estimatedKcalMin: 180,
      estimatedKcalMax: 260,
      kcalBodyWeightKg: new Prisma.Decimal(70.5),
      kcalConfidence: 'LOW',
      kcalEstimateVersion: 'workout-kcal:v1',
    });
    expect(Object.values(workoutDayEstimateColumns(null))).toEqual(
      Array(7).fill(null),
    );
  });
});
