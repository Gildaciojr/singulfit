import { CoachProfileAcquisitionField as Field } from '@prisma/client';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from './profile-answer-recognizer.service';
import { CoachProfileMutationCommandFactoryService } from './coach-profile-mutation.service';
import { ProfileQuestionSpecificationService } from './profile-question.service';
import { explicitPlanningIntent } from '../../conversation/understanding/explicit-planning-intent';
import { isWorkoutEffectAuthorized } from '../../workout/v2/workout-generation-authorization.policy';

const registry = new CoachProfileFieldRegistryService();
const questions = new ProfileQuestionSpecificationService(registry);
const recognizer = new ProfileAnswerRecognizerService(registry);
const factory = new CoachProfileMutationCommandFactoryService(registry);
const answer = (field: Field, text: string) =>
  recognizer.recognize(
    questions.forField(field, 'MISSING_CONTEXTUAL_FIELD'),
    text,
  );

describe('P0 explicit profile semantics and workout intent', () => {
  it.each(['Não', 'Nenhum', 'Nenhum específico', 'Não tenho preferência'])(
    'records explicit empty food lists with user provenance: %s',
    (text) => {
      for (const field of [
        Field.DECLARED_FOOD_PREFERENCES,
        Field.DECLARED_FOOD_REJECTIONS,
      ]) {
        const recognized = answer(field, text);
        expect(recognized).toMatchObject({
          disposition: 'RECOGNIZED',
          value: [],
          confirmationRequired: false,
        });
        expect(
          factory.create({
            userId: 'synthetic-user',
            answer: recognized,
            source: 'USER_REPORTED',
            referenceDate: '2026-10-14T12:00:00Z',
            sourceOperationKey: `synthetic-${field}`,
            reason: 'INITIAL_ANSWER',
          }),
        ).toMatchObject({
          action: 'SET',
          value: [],
          source: 'USER_REPORTED',
          confirmation: 'CONFIRMED',
        });
      }
    },
  );
  it.each(['talvez não', 'Não quero gerar dieta', 'Posso comer camarão?'])(
    'does not store conversational text as food: %s',
    (text) => {
      expect(answer(Field.DECLARED_FOOD_REJECTIONS, text).disposition).not.toBe(
        'RECOGNIZED',
      );
    },
  );
  it.each(['3x', 'três vezes', '3 dias', '3 vezes na semana'])(
    'recognizes frequency without inventing days: %s',
    (text) => {
      expect(answer(Field.WEEKLY_FREQUENCY, text)).toMatchObject({
        disposition: 'RECOGNIZED',
        value: 3,
      });
      expect(answer(Field.AVAILABLE_TRAINING_DAYS, text).value).toBeUndefined();
    },
  );
  it('recognizes the reported home workout sequence without fabricating equipment or medical facts', () => {
    expect(answer(Field.TRAINING_MODALITY, 'Em casa').value).toBe(
      'HOME_WORKOUT',
    );
    expect(answer(Field.TRAINING_ENVIRONMENT, 'Em casa').value).toBe('HOME');
    expect(answer(Field.PHYSICAL_LIMITATIONS, 'Não')).toMatchObject({
      value: [],
      confirmationRequired: true,
    });
    expect(
      answer(Field.AVAILABLE_TRAINING_DAYS, 'Segunda Quarta Sexta').value,
    ).toEqual(['MONDAY', 'WEDNESDAY', 'FRIDAY']);
    expect(answer(Field.AVAILABLE_EQUIPMENT, 'Não sei').value).toBeUndefined();
  });
  it.each([
    'treino',
    'meu treino',
    'quero meu treino',
    'treino em casa',
    'quero ver meu treino atual',
  ])('recognizes a read/topic without generation authority: %s', (text) => {
    expect(explicitPlanningIntent(text)).toBe('CURRENT_PLAN_REQUEST');
    expect(isWorkoutEffectAuthorized(text)).toBe(false);
  });
  it.each([
    'preciso de um treino',
    'monte um treino',
    'quero treinar',
    'preciso começar a treinar',
    'quero um treino de corrida',
    'quero treinar segunda, quarta e sexta',
  ])('recognizes an explicit creation request: %s', (text) => {
    expect(explicitPlanningIntent(text)).toBe('WORKOUT_PLAN_REQUEST');
    expect(isWorkoutEffectAuthorized(text)).toBe(true);
  });
  it('keeps explicit changes distinct from creation and read', () => {
    expect(explicitPlanningIntent('mude meu treino')).toBe(
      'WORKOUT_PLAN_UPDATE_REQUEST',
    );
    expect(isWorkoutEffectAuthorized('não quero um treino')).toBe(false);
  });
});
