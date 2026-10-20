import type { PrismaService } from '../prisma/prisma.service';
import { NutritionIntakeLedgerService } from './nutrition-intake-ledger.service';

describe('NutritionIntakeLedgerService.hydrationGoalReached', () => {
  it.each([
    ['partial volume below the goal', [['WATER_ADD', 500]], 2000, false],
    [
      'several partials still below the goal',
      [
        ['WATER_ADD', 800],
        ['WATER_ADD', 700],
      ],
      2000,
      false,
    ],
    ['volume exactly at the goal', [['WATER_TOTAL', 2000]], 2000, true],
    [
      'additions that exceed the goal',
      [
        ['WATER_ADD', 1200],
        ['WATER_ADD', 1000],
      ],
      2000,
      true,
    ],
    [
      'a later lower total replacing an earlier high one',
      [
        ['WATER_ADD', 2500],
        ['WATER_TOTAL', 1000],
      ],
      2000,
      false,
    ],
    ['records without a declared goal', [['WATER_TOTAL', 3000]], null, false],
    ['a declared goal without any record', [], 2000, false],
    ['a zero total against a goal', [['WATER_TOTAL', 0]], 2000, false],
  ] as const)('%s → %s', async (_name, records, goalMl, expected) => {
    const prisma = {
      nutritionIntakeRecord: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            records.map(([kind, volumeMl]) => ({ kind, volumeMl })),
          ),
        findFirst: jest
          .fn()
          .mockResolvedValue(goalMl === null ? null : { volumeMl: goalMl }),
      },
    };
    const ledger = new NutritionIntakeLedgerService(
      prisma as unknown as PrismaService,
    );

    await expect(
      ledger.hydrationGoalReached(
        'user-id',
        new Date('2026-08-19T18:00:00.000Z'),
        'America/Sao_Paulo',
      ),
    ).resolves.toBe(expected);

    expect(prisma.nutritionIntakeRecord.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'user-id',
          kind: 'WATER_GOAL',
        }),
      }),
    );
    expect(prisma.nutritionIntakeRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'user-id',
          kind: { in: ['WATER_ADD', 'WATER_TOTAL'] },
        }),
      }),
    );
  });
});
