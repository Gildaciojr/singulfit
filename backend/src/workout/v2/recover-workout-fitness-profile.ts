import { FitnessGoal, Gender, ActivityLevel, Prisma } from '@prisma/client';
import {
  ACTIVATION_ONBOARDING_PROFILE_SOURCE_KEY,
  ACTIVATION_ONBOARDING_SOURCE_KEY,
} from '../../activation/activation-onboarding.constants';
import {
  fitnessDetails,
  readFitnessDetail,
  type FitnessDetail,
} from '../../context/profile-acquisition/fitness-detail';
import type { PrismaService } from '../../prisma/prisma.service';

export class MissingWorkoutProfileDetail extends Error {
  constructor(
    readonly field:
      | Exclude<FitnessDetail, 'BIRTH_DATE'>
      | 'AGE'
      | 'PRIMARY_GOAL',
  ) {
    super('Falta uma informação para personalizar seu treino.');
  }
}

function object(value: Prisma.JsonValue | undefined): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

export async function recoverWorkoutFitnessProfile(
  db: PrismaService,
  userId: string,
  at: Date,
) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      onboardingCompleted: true,
      fitnessProfile: { select: { id: true } },
      nutritionProfile: true,
      conversationMemories: {
        where: {
          OR: [
            {
              memoryType: 'LONG_TERM',
              sourceKey: ACTIVATION_ONBOARDING_PROFILE_SOURCE_KEY,
            },
            {
              memoryType: 'SHORT_TERM',
              sourceKey: ACTIVATION_ONBOARDING_SOURCE_KEY,
            },
          ],
        },
        select: { sourceKey: true, content: true },
      },
      coachProfileFieldValues: {
        where: {
          isActive: true,
          status: 'CONFIRMED',
          referenceDate: { lte: at },
          field: { in: [...fitnessDetails, 'PRIMARY_GOAL'] },
        },
        orderBy: { referenceDate: 'desc' },
        select: { field: true, textValue: true },
      },
    },
  });
  if (user.fitnessProfile || !user.onboardingCompleted)
    return user.fitnessProfile?.id;
  const nutrition = user.nutritionProfile;
  const memory = (key: string) =>
    object(user.conversationMemories.find((m) => m.sourceKey === key)?.content);
  const saved = object(
    memory(ACTIVATION_ONBOARDING_PROFILE_SOURCE_KEY).profile,
  );
  const session = memory(ACTIVATION_ONBOARDING_SOURCE_KEY);
  const answers = session.status === 'COMPLETED' ? object(session.answers) : {};
  const confirmed = (field: FitnessDetail | 'PRIMARY_GOAL') =>
    user.coachProfileFieldValues.find((v) => v.field === field)?.textValue;
  const detail = (field: FitnessDetail, key: string, current: unknown) => {
    for (const value of [confirmed(field), current, saved[key], answers[key]]) {
      if (value == null) continue;
      const parsed = readFitnessDetail(field, String(value));
      if (parsed !== undefined) return parsed;
    }
    throw new MissingWorkoutProfileDetail(
      field === 'BIRTH_DATE' ? 'AGE' : field,
    );
  };
  const goal = [
    confirmed('PRIMARY_GOAL'),
    nutrition?.goal,
    saved.goal,
    answers.fitnessGoal,
  ].find((v) => Object.values(FitnessGoal).includes(v as FitnessGoal)) as
    | FitnessGoal
    | undefined;
  if (!goal) throw new MissingWorkoutProfileDetail('PRIMARY_GOAL');
  const data = {
    userId,
    goal,
    gender: detail('SEX', 'gender', nutrition?.sex) as Gender,
    birthDate: new Date(
      detail(
        'BIRTH_DATE',
        'birthDate',
        nutrition?.birthDate.toISOString().slice(0, 10),
      ),
    ),
    heightCm: Number(detail('HEIGHT', 'heightCm', nutrition?.heightCm)),
    currentWeightKg: detail(
      'CURRENT_WEIGHT',
      'currentWeightKg',
      nutrition?.currentWeightKg,
    ),
    targetWeightKg: detail(
      'TARGET_WEIGHT',
      'targetWeightKg',
      nutrition?.targetWeightKg,
    ),
    activityLevel: detail(
      'ACTIVITY_LEVEL',
      'activityLevel',
      nutrition?.activityLevel,
    ) as ActivityLevel,
  };
  await db.fitnessProfile.createMany({ data: [data], skipDuplicates: true });
  return (
    await db.fitnessProfile.findUniqueOrThrow({
      where: { userId },
      select: { id: true },
    })
  ).id;
}
