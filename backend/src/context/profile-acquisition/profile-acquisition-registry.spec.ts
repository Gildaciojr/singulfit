import {
  CoachProfileAcquisitionField,
  CoachProfileValueType,
} from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { ProfileAcquisitionDecision } from '../coach-adaptive-profile-collector.contract';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from './profile-answer-recognizer.service';
import {
  ProfileQuestionRealizerService,
  ProfileQuestionSpecificationService,
} from './profile-question.service';
import { ProfileAcquisitionOperationalConfigService } from './profile-acquisition-operational-config.service';

describe('Structured profile acquisition registry and recognition', () => {
  const registry = new CoachProfileFieldRegistryService();
  const questions = new ProfileQuestionSpecificationService(registry);
  const recognizer = new ProfileAnswerRecognizerService(registry);
  const realizer = new ProfileQuestionRealizerService();

  function specification(field: CoachProfileAcquisitionField) {
    return questions.forField(field, 'MISSING_CONTEXTUAL_FIELD');
  }

  it.each([
    'minha esposa quer emagrecer',
    'n\u00e3o quero perder gordura',
    'talvez ganhar massa',
    'perder peso ou ganhar massa',
  ])('does not commit an unresolved goal: %s', (answer) => {
    expect(
      recognizer.recognize(specification('PRIMARY_GOAL'), answer).value,
    ).toBeUndefined();
  });
  it.each([
    ['PRIMARY_GOAL', 'Quero ganhar massa muscular', 'MUSCLE_GAIN'],
    ['PRIMARY_GOAL', 'perder gordura', 'WEIGHT_LOSS'],
    ['PRIMARY_GOAL', 'manter meu peso', 'MAINTENANCE'],
    ['TRAINING_MODALITY', 'academia', 'GYM_STRENGTH'],
    ['TRAINING_ENVIRONMENT', 'academia normal', 'FULL_GYM'],
    ['TRAINING_ENVIRONMENT', 'treino numa academia', 'FULL_GYM'],
    ['TRAINING_ENVIRONMENT', 'em casa', 'HOME'],
    ['TRAINING_ENVIRONMENT', 'treino em casa', 'HOME'],
    ['WEEKLY_FREQUENCY', 'cinco vezes', 5],
    ['WEEKLY_FREQUENCY', '5x', 5],
    ['WEEKLY_FREQUENCY', 'umas cinco vezes', 5],
    ['WEEKLY_FREQUENCY', 'uma vez', 1],
    ['SESSION_DURATION_MINUTES', '45 minutos', 45],
    ['SESSION_DURATION_MINUTES', 'mais ou menos uma hora', 60],
    ['PHYSICAL_LIMITATIONS', 'não tenho nenhuma limitação', []],
    ['PHYSICAL_LIMITATIONS', 'meu joelho incomoda', ['meu joelho incomoda']],
    ['ALLERGIES', 'sou alérgico a amendoim', ['amendoim']],
    ['CURRENT_RUNNING_DISTANCE', 'hoje corro uns 3 km', 3000],
  ] as const)(
    'recognizes natural %s declaration %s without inventing a value',
    (field, text, value) => {
      expect(recognizer.recognize(specification(field), text)).toMatchObject({
        disposition: 'RECOGNIZED',
        value,
      });
    },
  );
  it.each([
    ['academia', 'FULL_GYM'],
    ['academia normal', 'FULL_GYM'],
    ['treino numa academia', 'FULL_GYM'],
    ['eu treino na academia', 'FULL_GYM'],
    ['academia completa', 'FULL_GYM'],
    ['minha academia é pequena', 'LIMITED_GYM'],
    ['treino em casa', 'HOME'],
    ['corro na rua', 'ROAD'],
    ['não treino em academia, treino em casa', 'HOME'],
    ['academia não, treino em casa', 'HOME'],
    ['não treino em casa, treino na academia', 'FULL_GYM'],
    ['não vou à academia, corro na rua', 'ROAD'],
  ])('resolves affirmative environment in %s as %s', (text, value) => {
    expect(
      recognizer.recognize(specification('TRAINING_ENVIRONMENT'), text),
    ).toMatchObject({
      disposition: 'RECOGNIZED',
      value,
    });
  });
  it.each([
    'não treino em academia',
    'não faço academia',
    'não vou à academia',
    'não tenho academia perto',
    'não gosto de academia',
    'academia não',
    'hoje não vou treinar na academia',
    'não tenho acesso a academia',
  ])('does not infer permanent gym access from %s', (text) => {
    const answer = recognizer.recognize(
      specification('TRAINING_ENVIRONMENT'),
      text,
    );
    expect(answer.disposition).not.toBe('RECOGNIZED');
    expect(answer.value).toBeUndefined();
  });
  it.each(['treino na academia e em casa', 'academia e casa'])(
    'asks for clarification for multiple affirmative environments: %s',
    (text) => {
      expect(
        recognizer.recognize(specification('TRAINING_ENVIRONMENT'), text),
      ).toMatchObject({
        disposition: 'UNKNOWN',
        reasonCode: 'AMBIGUOUS_ANSWER',
      });
    },
  );
  it('does not diagnose lactose intolerance from an ambiguous negative declaration', () => {
    const answer = recognizer.recognize(
      specification('FOOD_INTOLERANCES'),
      'não posso com lactose',
    );
    expect(answer.disposition).not.toBe('RECOGNIZED');
    expect(answer.value).toBeUndefined();
    expect(realizer.realize(specification('FOOD_INTOLERANCES')).text).toContain(
      '?',
    );
  });

  it.each([
    'Não',
    'Não.',
    'nada',
    'não tenho nenhuma',
    'nao',
    'não tenho',
    'não tenho alergia',
    'não tenho alergias',
    'não tenho nenhuma alergia',
    'não tenho nenhuma alergia alimentar',
    'nenhuma',
    'nenhuma alergia',
    'Eu não tenho nenhuma alergia alimentar',
  ])('canonicalizes absent allergies: %s', (answer) => {
    expect(
      recognizer.recognize(
        specification(CoachProfileAcquisitionField.ALLERGIES),
        answer,
      ),
    ).toMatchObject({ disposition: 'RECOGNIZED', value: [] });
  });

  it.each([
    ['amendoim', ['amendoim']],
    ['tenho alergia a amendoim', ['amendoim']],
    ['amendoim e camarão', ['amendoim', 'camarão']],
  ])('preserves declared allergies: %s', (answer, value) => {
    expect(
      recognizer.recognize(
        specification(CoachProfileAcquisitionField.ALLERGIES),
        answer,
      ),
    ).toMatchObject({ value });
  });

  it.each([
    'Sim',
    'Sim.',
    'Pode',
    'Pode.',
    'Pode salvar',
    'Pode salvar assim',
    'Correto',
    'Correto.',
    'Isso mesmo',
    'Isso mesmo.',
  ])('accepts natural confirmation: %s', (answer) => {
    expect(recognizer.recognizeConfirmation(answer).disposition).toBe(
      'CONFIRMED',
    );
  });

  it.each([
    ['Pode. Eu não tenho nenhuma alergia alimentar', 'CONFIRMED_VALUE', []],
    ['Isso mesmo, não tenho alergia.', 'CONFIRMED_VALUE', []],
    [
      'Não, na verdade tenho alergia a amendoim.',
      'CORRECTED_VALUE',
      ['amendoim'],
    ],
  ] as const)(
    'resolves the same field in compound confirmation: %s',
    (answer, disposition, value) => {
      expect(
        recognizer.recognizeContextualConfirmation(
          CoachProfileAcquisitionField.ALLERGIES,
          answer,
        ),
      ).toEqual({ disposition, value });
      expect(
        recognizer.recognizeContextualConfirmation(
          CoachProfileAcquisitionField.FOOD_INTOLERANCES,
          answer,
        ).disposition,
      ).toBe('UNRELATED');
    },
  );

  it.each([
    'acho que sim',
    'talvez',
    'não sei',
    'Pode, mas talvez tenha alergia',
    'Pode. Eu não tenho alergia a amendoim',
  ])('does not confirm an uncertain answer: %s', (answer) => {
    expect(
      recognizer.recognizeContextualConfirmation(
        CoachProfileAcquisitionField.ALLERGIES,
        answer,
      ).disposition,
    ).toBe('UNRELATED');
  });

  it.each([
    'não tenho alergia',
    'não tenho nenhuma alergia alimentar',
    'Eu não tenho nenhuma alergia alimentar',
  ])('treats a repeated negative value as a field correction: %s', (answer) => {
    expect(
      recognizer.recognizeContextualConfirmation(
        CoachProfileAcquisitionField.ALLERGIES,
        answer,
      ),
    ).toEqual({ disposition: 'CORRECTED_VALUE', value: [] });
  });

  it('releases an unequivocal current-workout command', () => {
    expect(
      recognizer.recognizeContextualConfirmation(
        CoachProfileAcquisitionField.ALLERGIES,
        'Qual é meu treino atual?',
      ).disposition,
    ).toBe('NOT_APPLICABLE');
  });

  it('registers every persistent field exactly once with immutable policies', () => {
    const definitions = registry.all();
    expect(definitions.map((definition) => definition.field).sort()).toEqual(
      Object.values(CoachProfileAcquisitionField).sort(),
    );
    expect(
      new Set(definitions.map((definition) => definition.field)).size,
    ).toBe(definitions.length);
    for (const definition of definitions) {
      expect(definition.definitionVersion).toBe(1);
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.allowedOptions)).toBe(true);
      expect(Object.isFrozen(definition.dependencies)).toBe(true);
      expect(Object.isFrozen(definition.consumers)).toBe(true);
    }
    expect(
      registry.get(CoachProfileAcquisitionField.FOOD_INTOLERANCES),
    ).toMatchObject({
      valueType: CoachProfileValueType.TEXT_LIST,
      confirmationPolicy: 'ALWAYS_EXPLICIT',
      inferencePolicy: 'PROHIBITED',
      sensitivity: 'SENSITIVE',
    });
    expect(registry.get(CoachProfileAcquisitionField.ALLERGIES)).toMatchObject({
      domain: 'NUTRITION',
      valueType: CoachProfileValueType.TEXT_LIST,
      priority: 'CRITICAL',
      confirmationPolicy: 'ALWAYS_EXPLICIT',
      inferencePolicy: 'PROHIBITED',
      updatePolicy: 'EXPLICIT_ON_CONFLICT',
      sensitivity: 'SENSITIVE',
      consumers: [
        'COACH_PROFILE_SNAPSHOT',
        'ADAPTIVE_PROFILE_COLLECTOR',
        'NUTRITION_PLANNING_V2',
      ],
      definitionVersion: 1,
    });
    expect(
      registry.get(CoachProfileAcquisitionField.MEDICAL_CONDITIONS),
    ).toMatchObject({
      domain: 'NUTRITION',
      valueType: CoachProfileValueType.TEXT_LIST,
      priority: 'CRITICAL',
      confirmationPolicy: 'ALWAYS_EXPLICIT',
      inferencePolicy: 'PROHIBITED',
      updatePolicy: 'EXPLICIT_ON_CONFLICT',
      sensitivity: 'SENSITIVE',
      consumers: [
        'COACH_PROFILE_SNAPSHOT',
        'ADAPTIVE_PROFILE_COLLECTOR',
        'NUTRITION_PLANNING_V2',
      ],
      definitionVersion: 1,
    });
  });

  it('creates one channel-independent question and realizes a versioned natural template', () => {
    const question = specification(
      CoachProfileAcquisitionField.TRAINING_MODALITY,
    );
    const realized = realizer.realize(question);
    expect(question).toMatchObject({
      responseType: 'OPTION',
      allowsFreeText: true,
      version: 1,
    });
    expect(question.allowedOptions).toHaveLength(8);
    expect(realized.text).toContain('Onde ou como');
    expect(realized.text.split('?')).toHaveLength(2);
    expect(Object.isFrozen(question)).toBe(true);
    expect(Object.isFrozen(question.allowedOptions)).toBe(true);
    expect(Object.isFrozen(realized)).toBe(true);
    expect(JSON.parse(JSON.stringify(question))).toEqual(question);
  });

  it('recognizes explicit confirmation through the existing recognizer and realizes no raw payload', () => {
    const question = specification(
      CoachProfileAcquisitionField.FOOD_INTOLERANCES,
    );
    const confirmation = recognizer.recognizeConfirmation('sim, pode salvar');
    const realized = realizer.realizeConfirmation(question, ['LACTOSE']);

    expect(confirmation).toEqual({
      disposition: 'CONFIRMED',
      confidence: 'DETERMINISTIC',
      reasonCode: 'USER_CONFIRMED_VALUE',
    });
    expect(realized.text).toBe(
      'Só para confirmar: LACTOSE. Posso salvar assim?',
    );
    expect(Object.isFrozen(confirmation)).toBe(true);
    expect(Object.isFrozen(realized)).toBe(true);
  });

  it.each([
    [
      CoachProfileAcquisitionField.TRAINING_MODALITY,
      'academia',
      'GYM_STRENGTH',
    ],
    [CoachProfileAcquisitionField.TRAINING_MODALITY, 'em casa', 'HOME_WORKOUT'],
    [CoachProfileAcquisitionField.TRAINING_MODALITY, 'corrida', 'RUNNING'],
    [CoachProfileAcquisitionField.TRAINING_MODALITY, 'bike', 'CYCLING'],
    [CoachProfileAcquisitionField.TRAINING_MODALITY, 'CrossFit', 'CROSSFIT'],
    [CoachProfileAcquisitionField.WEEKLY_FREQUENCY, 'três dias', 3],
    [
      CoachProfileAcquisitionField.SESSION_DURATION_MINUTES,
      'uns 45 minutos',
      45,
    ],
    [
      CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT,
      'não tenho equipamento',
      ['BODYWEIGHT'],
    ],
    [
      CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT,
      'halteres e elásticos',
      ['DUMBBELL', 'RESISTANCE_BAND'],
    ],
    [
      CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT,
      'Todos de uma academia comum',
      [
        'BODYWEIGHT',
        'BARBELL',
        'BENCH',
        'CABLE',
        'DUMBBELL',
        'MACHINE',
        'PULL_UP_BAR',
        'TREADMILL',
      ],
    ],
    [CoachProfileAcquisitionField.DESIRED_MEAL_COUNT, 'quatro refeições', 4],
    [CoachProfileAcquisitionField.EATING_PATTERN, 'vegetariano', 'VEGETARIAN'],
    [
      CoachProfileAcquisitionField.FOOD_INTOLERANCES,
      'intolerância à lactose',
      ['LACTOSE'],
    ],
    [CoachProfileAcquisitionField.ALLERGIES, 'amendoim', ['amendoim']],
    [
      CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
      'Hipertensão',
      ['Hipertensão'],
    ],
    [
      CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS,
      'segunda, terça, quinta e sábado',
      ['MONDAY', 'TUESDAY', 'THURSDAY', 'SATURDAY'],
    ],
  ])('recognizes %s deterministically from %s', (field, answer, expected) => {
    const first = recognizer.recognize(specification(field), answer);
    const second = recognizer.recognize(specification(field), answer);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      disposition: 'RECOGNIZED',
      value: expected,
      confidence: 'DETERMINISTIC',
    });
    expect(Object.isFrozen(first)).toBe(true);
    if (Array.isArray(first.value)) {
      expect(Object.isFrozen(first.value)).toBe(true);
    }
  });

  it('distinguishes refusal, deferral, uncertainty, invalid range and unrelated text', () => {
    const field = CoachProfileAcquisitionField.WEEKLY_FREQUENCY;
    expect(
      recognizer.recognize(specification(field), 'não quero responder')
        .disposition,
    ).toBe('DECLINED');
    expect(
      recognizer.recognize(specification(field), 'depois vejo').disposition,
    ).toBe('DEFERRED');
    expect(
      recognizer.recognize(specification(field), 'não sei').disposition,
    ).toBe('UNKNOWN');
    expect(
      recognizer.recognize(specification(field), '12 vezes').disposition,
    ).toBe('INVALID');
    expect(
      recognizer.recognize(specification(field), 'gosto de música').disposition,
    ).toBe('UNRELATED');
  });

  it('requires explicit confirmation for a sensitive confirmed absence', () => {
    const result = recognizer.recognize(
      specification(CoachProfileAcquisitionField.FOOD_INTOLERANCES),
      'não tenho',
    );
    expect(result).toMatchObject({
      disposition: 'RECOGNIZED',
      value: [],
      confirmationRequired: true,
    });
  });

  it.each(['nenhuma', 'não tenho alergias'])(
    'recognizes explicit absence of allergies from %s without persisting a sentinel',
    (answer) => {
      const result = recognizer.recognize(
        specification(CoachProfileAcquisitionField.ALLERGIES),
        answer,
      );
      expect(result).toMatchObject({
        disposition: 'RECOGNIZED',
        value: [],
        confirmationRequired: true,
      });
      expect(result.value).not.toContain('nenhuma');
    },
  );

  it('bridges allergies to the collector and realizes its explicit template', () => {
    const question = specification(CoachProfileAcquisitionField.ALLERGIES);
    expect(questions.toCollectorField(question.field)).toBe('ALLERGIES');
    expect(realizer.realize(question).text).toBe(
      'Você possui alguma alergia alimentar? Se não possuir, pode dizer que não.',
    );
  });

  it('bridges medical conditions and recognizes explicit absence without a sentinel', () => {
    const decision: ProfileAcquisitionDecision = {
      intent: 'DIET_PLAN_REQUEST',
      shouldAsk: true,
      selectedCandidate: {
        field: 'MEDICAL_CONDITIONS',
        domain: 'SAFETY',
        importance: 'IMPORTANT',
        state: 'READY_TO_ASK',
        knowledgeStatus: 'REQUIRES_CONFIRMATION',
        confirmationPolicy: 'EXPLICIT_CONFIRMATION_REQUIRED',
        dependencies: [],
        unmetDependencies: [],
        blocksPlans: [],
        reason: 'MISSING_CONTEXTUAL_FIELD',
      },
      orderedCandidates: [],
      readiness: [],
      reason: 'FIELD_SELECTED',
    };
    const bridgedQuestion = questions.fromDecision(decision);
    const question = specification(
      CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
    );
    const result = recognizer.recognize(question, 'não');

    expect(bridgedQuestion?.field).toBe(
      CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
    );
    expect(questions.toCollectorField(question.field)).toBe(
      'MEDICAL_CONDITIONS',
    );
    expect(realizer.realize(question).text).toBe(
      'Você possui alguma condição de saúde ou condição médica relevante que eu deva considerar? Se não possuir, pode dizer que não.',
    );
    expect(result).toMatchObject({
      disposition: 'RECOGNIZED',
      value: [],
      confirmationRequired: true,
    });
  });

  it('bridges physical limitations and preserves confirmed absence or useful detail', () => {
    const decision: ProfileAcquisitionDecision = {
      intent: 'WORKOUT_PLAN_REQUEST',
      shouldAsk: true,
      selectedCandidate: {
        field: 'PHYSICAL_LIMITATIONS',
        domain: 'SAFETY',
        importance: 'CRITICAL',
        state: 'READY_TO_ASK',
        knowledgeStatus: 'UNKNOWN',
        confirmationPolicy: 'EXPLICIT_CONFIRMATION_REQUIRED',
        dependencies: [],
        unmetDependencies: [],
        blocksPlans: ['WORKOUT'],
        reason: 'MISSING_CONTEXTUAL_FIELD',
      },
      orderedCandidates: [],
      readiness: [],
      reason: 'FIELD_SELECTED',
    };
    const bridged = questions.fromDecision(decision);
    const question = specification(
      CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
    );

    expect(bridged?.field).toBe(
      CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
    );
    expect(questions.toCollectorField(question.field)).toBe(
      'PHYSICAL_LIMITATIONS',
    );
    expect(realizer.realize(question).text).toContain(
      'limitação física, lesão ou movimento',
    );
    expect(recognizer.recognize(question, 'não tenho nenhuma')).toMatchObject({
      disposition: 'RECOGNIZED',
      value: [],
      confirmationRequired: true,
    });
    expect(
      recognizer.recognize(question, 'tenho dor e lesão no joelho'),
    ).toMatchObject({
      disposition: 'RECOGNIZED',
      value: ['dor', 'lesão no joelho'],
      confirmationRequired: true,
    });
  });

  it('keeps acquisition OFF by default and resolves configured modes deterministically', async () => {
    const module = await Test.createTestingModule({
      providers: [
        ProfileAcquisitionOperationalConfigService,
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
      ],
    }).compile();
    expect(
      module.get(ProfileAcquisitionOperationalConfigService).get(),
    ).toEqual({
      mode: 'OFF',
      questionExpirationHours: 48,
    });
  });
  it.each(['OFF', 'SHADOW', 'INTERNAL', 'PRODUCTIVE'])(
    'resolves explicit %s configuration',
    (mode) => {
      const config = new ProfileAcquisitionOperationalConfigService({
        get: () => ` ${mode.toLowerCase()} `,
      } as unknown as ConfigService);
      expect(config.get().mode).toBe(mode);
    },
  );
});
