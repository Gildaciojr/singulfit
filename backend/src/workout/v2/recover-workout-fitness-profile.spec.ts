import { recoverWorkoutFitnessProfile } from './recover-workout-fitness-profile';
import { ACTIVATION_ONBOARDING_PROFILE_SOURCE_KEY } from '../../activation/activation-onboarding.constants';
import { CoachProfileFieldRegistryService } from '../../context/profile-acquisition/coach-profile-field-registry.service';
import { ProfileQuestionSpecificationService } from '../../context/profile-acquisition/profile-question.service';
import { ProfileAnswerRecognizerService } from '../../context/profile-acquisition/profile-answer-recognizer.service';

it('recupera os dados do onboarding, pede só o peso que falta e usa a resposta na retomada', async () => {
  const profile = {
    gender: 'FEMALE',
    birthDate: '1990-08-15',
    heightCm: 168,
    targetWeightKg: '65',
    activityLevel: 'LIGHT',
    goal: 'MAINTENANCE',
  };
  const values: { field: string; textValue: string }[] = [];
  const user = {
    onboardingCompleted: true,
    fitnessProfile: null,
    nutritionProfile: null,
    conversationMemories: [
      {
        sourceKey: ACTIVATION_ONBOARDING_PROFILE_SOURCE_KEY,
        content: { profile },
      },
    ],
    coachProfileFieldValues: values,
  };
  const db = {
    user: { findUniqueOrThrow: jest.fn().mockResolvedValue(user) },
    fitnessProfile: {
      createMany: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'profile' }),
    },
  };
  const resume = () =>
    recoverWorkoutFitnessProfile(db as never, 'user', new Date());
  await expect(resume()).rejects.toMatchObject({ field: 'CURRENT_WEIGHT' });
  expect(db.fitnessProfile.createMany).not.toHaveBeenCalled();
  const registry = new CoachProfileFieldRegistryService();
  const question = new ProfileQuestionSpecificationService(
    registry,
  ).fromSelectedField('CURRENT_WEIGHT')!;
  const result = new ProfileAnswerRecognizerService(registry).recognize(
    question,
    'Hoje não sei',
  );
  expect(result.value).toBeUndefined();
  const answer = new ProfileAnswerRecognizerService(registry).recognize(
    question,
    'Estou com 67,5 kg',
  );
  expect(answer.value).toBe('67.5');
  values.push({ field: question.field, textValue: String(answer.value) });
  await expect(resume()).resolves.toBe('profile');
  expect(db.fitnessProfile.createMany).toHaveBeenCalledWith({
    data: [
      {
        ...profile,
        userId: 'user',
        birthDate: new Date(profile.birthDate),
        currentWeightKg: '67.5',
      },
    ],
    skipDuplicates: true,
  });
});
