import { CoachProfileAcquisitionField as F } from '@prisma/client';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from './profile-answer-recognizer.service';
import { ProfileQuestionSpecificationService } from './profile-question.service';

// B1 (22/10): natural answers reach the same fact; a denied clause never
// becomes a fact; an answer that only denies asks again instead of guessing.
const registry = new CoachProfileFieldRegistryService();
const questions = new ProfileQuestionSpecificationService(registry);
const recognizer = new ProfileAnswerRecognizerService(registry);
const recognize = (field: F, text: string) =>
  recognizer.recognize(
    questions.forField(field, 'MISSING_CONTEXTUAL_FIELD'),
    text,
  );

describe('natural language profile corpus (B1)', () => {
  describe('critical: a denied item is never recorded', () => {
    it.each([
      [
        F.AVAILABLE_EQUIPMENT,
        'não tenho halteres, só elástico',
        ['RESISTANCE_BAND'],
      ],
      [
        F.AVAILABLE_EQUIPMENT,
        'tenho halteres mas não tenho banco',
        ['DUMBBELL'],
      ],
      [
        F.AVAILABLE_EQUIPMENT,
        'sem kettlebell, com halteres e banco',
        ['BENCH', 'DUMBBELL'],
      ],
      [
        F.AVAILABLE_EQUIPMENT,
        'não tenho halteres, barra ou kettlebell, só elástico',
        ['RESISTANCE_BAND'],
      ],
      [
        F.AVAILABLE_EQUIPMENT,
        'não tenho halteres, barra ou kettlebell mas tenho banco',
        ['BENCH'],
      ],
      [
        F.AVAILABLE_TRAINING_DAYS,
        'não posso segunda; terça e quinta posso',
        ['TUESDAY', 'THURSDAY'],
      ],
      [F.AVAILABLE_TRAINING_DAYS, 'segunda não, quarta sim', ['WEDNESDAY']],
      [
        F.AVAILABLE_TRAINING_DAYS,
        'todos os dias menos domingo',
        ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'],
      ],
      [
        F.AVAILABLE_TRAINING_DAYS,
        'segunda a sexta, exceto quarta',
        ['MONDAY', 'TUESDAY', 'THURSDAY', 'FRIDAY'],
      ],
      [
        F.AVAILABLE_TRAINING_DAYS,
        'não posso segunda, quarta e sexta; terça e quinta posso',
        ['TUESDAY', 'THURSDAY'],
      ],
      [
        F.AVAILABLE_TRAINING_DAYS,
        'não posso segunda, terça posso',
        ['TUESDAY'],
      ],
    ] as const)('%s "%s" -> %j', (field, text, value) => {
      expect(recognize(field, text)).toMatchObject({
        disposition: 'RECOGNIZED',
        value,
      });
    });

    it.each([
      [F.TRAINING_EXPERIENCE, 'não sou iniciante'],
      [F.AVAILABLE_TRAINING_DAYS, 'não posso segunda'],
      [F.AVAILABLE_EQUIPMENT, 'não tenho halteres'],
      [F.AVAILABLE_EQUIPMENT, 'não tenho halteres, barra ou kettlebell'],
      [F.AVAILABLE_TRAINING_DAYS, 'não posso segunda, quarta e sexta'],
    ])(
      '%s "%s" asks again instead of recording the denied value',
      (field, text) => {
        expect(recognize(field, text).disposition).not.toBe('RECOGNIZED');
      },
    );

    it('a level stated after a denial wins: "não sou iniciante, sou intermediário"', () => {
      expect(
        recognize(
          F.TRAINING_EXPERIENCE,
          'não sou iniciante, sou intermediário',
        ),
      ).toMatchObject({ disposition: 'RECOGNIZED', value: 'INTERMEDIATE' });
    });

    it('"nunca treinei" still means beginner', () => {
      expect(recognize(F.TRAINING_EXPERIENCE, 'nunca treinei')).toMatchObject({
        disposition: 'RECOGNIZED',
        value: 'BEGINNER',
      });
    });
  });

  describe('variants reach the same fact', () => {
    it.each([
      [F.AVAILABLE_EQUIPMENT, 'só tenho elástico', ['RESISTANCE_BAND']],
      [F.AVAILABLE_EQUIPMENT, 'tenho halteres e banco', ['BENCH', 'DUMBBELL']],
      [F.WEEKLY_FREQUENCY, 'consigo três vezes na semana', 3],
      [F.WEEKLY_FREQUENCY, 'posso treinar 4 vezes por semana', 4],
      [F.WEEKLY_FREQUENCY, '3x', 3],
      [F.WEEKLY_FREQUENCY, 'umas duas vezes', 2],
      [F.SESSION_DURATION_MINUTES, 'tenho uns 45 minutos', 45],
      [F.SESSION_DURATION_MINUTES, '45 min', 45],
      [F.SESSION_DURATION_MINUTES, 'meia hora', 30],
      [F.SESSION_DURATION_MINUTES, 'uma hora', 60],
      [F.SESSION_DURATION_MINUTES, '1h30', 90],
      [F.SESSION_DURATION_MINUTES, 'uma hora e meia', 90],
      [F.SESSION_DURATION_MINUTES, 'mais ou menos 40 minutos', 40],
      [F.TRAINING_TIME, 'às sete da noite', '19:00'],
      [F.TRAINING_TIME, '7 da noite', '19:00'],
      [F.TRAINING_TIME, '7 da manhã', '07:00'],
      [F.TRAINING_TIME, '19h', '19:00'],
      [F.TRAINING_TIME, '18:30', '18:30'],
      [F.TRAINING_TIME, 'seis e meia da manhã', '06:30'],
      [F.TRAINING_TIME, 'meio-dia', '12:00'],
      [
        F.AVAILABLE_TRAINING_DAYS,
        'segunda a sexta',
        ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'],
      ],
      [F.AVAILABLE_TRAINING_DAYS, 'só fim de semana', ['SATURDAY', 'SUNDAY']],
      [
        F.AVAILABLE_TRAINING_DAYS,
        'segunda, quarta e sexta',
        ['MONDAY', 'WEDNESDAY', 'FRIDAY'],
      ],
      [F.TRAINING_EXPERIENCE, 'sou intermediário', 'INTERMEDIATE'],
    ] as const)('%s "%s" -> %j', (field, text, value) => {
      expect(recognize(field, text)).toMatchObject({
        disposition: 'RECOGNIZED',
        value,
      });
    });
  });

  it('a spelled number without a time marker is not a time ("uma vez")', () => {
    expect(recognize(F.TRAINING_TIME, 'uma vez').disposition).not.toBe(
      'RECOGNIZED',
    );
  });
});
