import { Injectable } from '@nestjs/common';
import {
  CoachProfileAcquisitionField,
  CoachProfileValueType,
} from '@prisma/client';
import type {
  ProfileAcquisitionDecision,
  ProfileAcquisitionField,
} from '../coach-adaptive-profile-collector.contract';
import {
  modalityAcceptedByYes,
  modalityPromptKind,
  type ModalityPromptKind,
  ProfileQuestionKind,
  ProfileQuestionReason,
  ProfileQuestionSpecification,
  ProfileResponseType,
  RealizedProfileQuestion,
  RecognizedProfileValue,
} from './profile-acquisition.contract';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';

const FIELD_BRIDGE: Readonly<
  Partial<
    Record<
      NonNullable<ProfileAcquisitionDecision['selectedCandidate']>['field'],
      CoachProfileAcquisitionField
    >
  >
> = Object.freeze({
  AGE: CoachProfileAcquisitionField.BIRTH_DATE,
  HEIGHT: CoachProfileAcquisitionField.HEIGHT,
  CURRENT_WEIGHT: CoachProfileAcquisitionField.CURRENT_WEIGHT,
  TARGET_WEIGHT: CoachProfileAcquisitionField.TARGET_WEIGHT,
  SEX: CoachProfileAcquisitionField.SEX,
  ACTIVITY_LEVEL: CoachProfileAcquisitionField.ACTIVITY_LEVEL,
  PRIMARY_GOAL: CoachProfileAcquisitionField.PRIMARY_GOAL,
  TRAINING_MODALITY: CoachProfileAcquisitionField.TRAINING_MODALITY,
  TRAINING_EXPERIENCE: CoachProfileAcquisitionField.TRAINING_EXPERIENCE,
  PHYSICAL_LIMITATIONS: CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
  TRAINING_FREQUENCY: CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
  SESSION_DURATION: CoachProfileAcquisitionField.SESSION_DURATION_MINUTES,
  TRAINING_ENVIRONMENT: CoachProfileAcquisitionField.TRAINING_ENVIRONMENT,
  TRAINING_EQUIPMENT: CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT,
  PERCEIVED_CONDITIONING: CoachProfileAcquisitionField.PERCEIVED_CONDITIONING,
  INTENSITY_PREFERENCE: CoachProfileAcquisitionField.PREFERRED_INTENSITY,
  CARDIO_AVAILABILITY: CoachProfileAcquisitionField.CARDIO_AVAILABILITY,
  TRAINING_FORMAT_PREFERENCE:
    CoachProfileAcquisitionField.TRAINING_FORMAT_PREFERENCE,
  MEAL_COUNT: CoachProfileAcquisitionField.DESIRED_MEAL_COUNT,
  FOOD_INTOLERANCES: CoachProfileAcquisitionField.FOOD_INTOLERANCES,
  ALLERGIES: CoachProfileAcquisitionField.ALLERGIES,
  MEDICAL_CONDITIONS: CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
  DECLARED_FOOD_PREFERENCES:
    CoachProfileAcquisitionField.DECLARED_FOOD_PREFERENCES,
  DECLARED_FOOD_REJECTIONS:
    CoachProfileAcquisitionField.DECLARED_FOOD_REJECTIONS,
  DIETARY_PATTERN: CoachProfileAcquisitionField.EATING_PATTERN,
  COOKING_AVAILABILITY: CoachProfileAcquisitionField.COOKING_AVAILABILITY,
  MEALS_AWAY_FROM_HOME: CoachProfileAcquisitionField.EATING_OUT_FREQUENCY,
  EATING_OUT_FREQUENCY: CoachProfileAcquisitionField.EATING_OUT_FREQUENCY,
  FOOD_BUDGET: CoachProfileAcquisitionField.FOOD_BUDGET_LEVEL,
  SUPPLEMENTATION: CoachProfileAcquisitionField.REPORTED_SUPPLEMENTATION,
  HYDRATION: CoachProfileAcquisitionField.REPORTED_HYDRATION,
  MEAL_TIMES: CoachProfileAcquisitionField.MEAL_TIMES,
  TRAINING_TIME: CoachProfileAcquisitionField.TRAINING_TIME,
  RETURNING_AFTER_BREAK: CoachProfileAcquisitionField.RETURNING_AFTER_BREAK,
  AVAILABLE_TRAINING_DAYS: CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS,
  DAILY_TRAINING_WINDOWS: CoachProfileAcquisitionField.DAILY_TRAINING_WINDOWS,
  TARGET_DISTANCE: CoachProfileAcquisitionField.TARGET_DISTANCE,
  CURRENT_RUNNING_DISTANCE:
    CoachProfileAcquisitionField.CURRENT_RUNNING_DISTANCE,
});

const REVERSE_FIELD_BRIDGE: Readonly<
  Partial<Record<CoachProfileAcquisitionField, ProfileAcquisitionField>>
> = Object.freeze({
  BIRTH_DATE: 'AGE',
  HEIGHT: 'HEIGHT',
  CURRENT_WEIGHT: 'CURRENT_WEIGHT',
  TARGET_WEIGHT: 'TARGET_WEIGHT',
  SEX: 'SEX',
  ACTIVITY_LEVEL: 'ACTIVITY_LEVEL',
  PRIMARY_GOAL: 'PRIMARY_GOAL',
  TRAINING_MODALITY: 'TRAINING_MODALITY',
  TRAINING_EXPERIENCE: 'TRAINING_EXPERIENCE',
  PHYSICAL_LIMITATIONS: 'PHYSICAL_LIMITATIONS',
  WEEKLY_FREQUENCY: 'TRAINING_FREQUENCY',
  SESSION_DURATION_MINUTES: 'SESSION_DURATION',
  TRAINING_ENVIRONMENT: 'TRAINING_ENVIRONMENT',
  AVAILABLE_EQUIPMENT: 'TRAINING_EQUIPMENT',
  PERCEIVED_CONDITIONING: 'PERCEIVED_CONDITIONING',
  PREFERRED_INTENSITY: 'INTENSITY_PREFERENCE',
  CARDIO_AVAILABILITY: 'CARDIO_AVAILABILITY',
  TRAINING_FORMAT_PREFERENCE: 'TRAINING_FORMAT_PREFERENCE',
  RETURNING_AFTER_BREAK: 'RETURNING_AFTER_BREAK',
  DESIRED_MEAL_COUNT: 'MEAL_COUNT',
  EATING_PATTERN: 'DIETARY_PATTERN',
  FOOD_INTOLERANCES: 'FOOD_INTOLERANCES',
  ALLERGIES: 'ALLERGIES',
  MEDICAL_CONDITIONS: 'MEDICAL_CONDITIONS',
  DECLARED_FOOD_PREFERENCES: 'DECLARED_FOOD_PREFERENCES',
  DECLARED_FOOD_REJECTIONS: 'DECLARED_FOOD_REJECTIONS',
  FOOD_BUDGET_LEVEL: 'FOOD_BUDGET',
  COOKING_AVAILABILITY: 'COOKING_AVAILABILITY',
  EATING_OUT_FREQUENCY: 'EATING_OUT_FREQUENCY',
  REPORTED_HYDRATION: 'HYDRATION',
  REPORTED_SUPPLEMENTATION: 'SUPPLEMENTATION',
  MEAL_TIMES: 'MEAL_TIMES',
  TRAINING_TIME: 'TRAINING_TIME',
  AVAILABLE_TRAINING_DAYS: 'AVAILABLE_TRAINING_DAYS',
  DAILY_TRAINING_WINDOWS: 'DAILY_TRAINING_WINDOWS',
  TARGET_DISTANCE: 'TARGET_DISTANCE',
  CURRENT_RUNNING_DISTANCE: 'CURRENT_RUNNING_DISTANCE',
});

const TEMPLATE: Readonly<Record<CoachProfileAcquisitionField, string>> =
  Object.freeze({
    BIRTH_DATE: 'Qual é a sua data de nascimento? Por exemplo, 15/08/1990.',
    HEIGHT: 'Qual é a sua altura? Pode dizer em metros ou centímetros.',
    CURRENT_WEIGHT: 'Quanto você pesa hoje?',
    TARGET_WEIGHT: 'Que peso você gostaria de alcançar?',
    SEX: 'Qual sexo você informou no seu cadastro de saúde, feminino ou masculino?',
    ACTIVITY_LEVEL: 'Como é sua rotina de atividade física hoje?',
    PRIMARY_GOAL:
      'O que voc\u00ea gostaria de alcan\u00e7ar com o plano? Pode me contar do seu jeito.',
    TRAINING_MODALITY:
      'Onde ou como você pretende treinar: academia, em casa, corrida, bike, CrossFit ou outro formato?',
    TRAINING_EXPERIENCE:
      'Como você descreve sua experiência nessa modalidade: iniciante, intermediária ou avançada?',
    PHYSICAL_LIMITATIONS:
      'Você tem alguma limitação física, lesão ou movimento que eu precise considerar? Se não tiver, pode dizer que não.',
    WEEKLY_FREQUENCY:
      'Em quantos dias da semana você realmente consegue treinar?',
    SESSION_DURATION_MINUTES:
      'Quanto tempo você costuma conseguir reservar para cada treino?',
    TRAINING_ENVIRONMENT:
      'Em qual ambiente esses treinos vão acontecer na maior parte das vezes?',
    AVAILABLE_EQUIPMENT:
      'Quais equipamentos você terá disponíveis para treinar?',
    PERCEIVED_CONDITIONING:
      'Hoje, como você percebe seu condicionamento: baixo, moderado ou alto?',
    PREFERRED_INTENSITY:
      'Você prefere treinos leves, moderados ou mais intensos?',
    CARDIO_AVAILABILITY:
      'Você consegue incluir alguma atividade de cardio na sua rotina?',
    TRAINING_FORMAT_PREFERENCE:
      'Você prefere treinar individualmente, em grupo ou é flexível quanto a isso?',
    RETURNING_AFTER_BREAK:
      'Você está voltando aos treinos depois de uma pausa mais longa?',
    DESIRED_MEAL_COUNT:
      'Quantas refeições costumam funcionar bem na sua rotina diária?',
    EATING_PATTERN:
      'Seu padrão alimentar é onívoro, vegetariano, vegano, pescetariano, flexitariano ou outro?',
    FOOD_INTOLERANCES:
      'Existe alguma intolerância alimentar que você queira registrar? Se não houver, pode dizer que não.',
    ALLERGIES:
      'Você possui alguma alergia alimentar? Se não possuir, pode dizer que não.',
    MEDICAL_CONDITIONS:
      'Você possui alguma condição de saúde ou condição médica relevante que eu deva considerar? Se não possuir, pode dizer que não.',
    DECLARED_FOOD_PREFERENCES:
      'Quais alimentos você gostaria que aparecessem com mais frequência no seu plano?',
    DECLARED_FOOD_REJECTIONS:
      'Há algum alimento que você não gosta e prefere evitar?',
    FOOD_BUDGET_LEVEL:
      'Para a alimentação, você prefere opções mais econômicas, moderadas ou tem orçamento flexível?',
    COOKING_AVAILABILITY:
      'Quanto espaço você tem na rotina para cozinhar: nenhum, pouco, moderado ou bastante?',
    EATING_OUT_FREQUENCY:
      'Com que frequência você costuma fazer refeições fora de casa?',
    REPORTED_HYDRATION:
      'Como você avalia sua hidratação hoje: baixa, adequada ou alta?',
    REPORTED_SUPPLEMENTATION:
      'Você usa algum suplemento atualmente? Se não usa, pode dizer que não.',
    MEAL_TIMES: 'Quais horários de refeição costumam funcionar para você?',
    TRAINING_TIME: 'Qual horário costuma funcionar melhor para seus treinos?',
    AVAILABLE_TRAINING_DAYS:
      'Quais dias da semana costumam estar disponíveis para treino?',
    DAILY_TRAINING_WINDOWS:
      'Em quais janelas de horário você consegue treinar nesses dias?',
    TARGET_DISTANCE:
      'Qual distância você quer conseguir completar? Pode responder em km.',
    CURRENT_RUNNING_DISTANCE:
      'Hoje você consegue correr quantos km sem parar? Responda com a unidade (ex.: 2 km ou 500 m), ou 0 se ainda não corre.',
  });

@Injectable()
export class ProfileQuestionSpecificationService {
  constructor(private readonly registry: CoachProfileFieldRegistryService) {}

  fromDecision(
    decision: ProfileAcquisitionDecision,
  ): ProfileQuestionSpecification | null {
    const candidate = decision.selectedCandidate;
    if (!decision.shouldAsk || !candidate) return null;
    const field = FIELD_BRIDGE[candidate.field];
    if (!field) return null;
    const reason: ProfileQuestionReason =
      candidate.state === 'WAITING_CONFIRMATION'
        ? 'CONFIRMATION_REQUIRED'
        : 'MISSING_CONTEXTUAL_FIELD';
    if (candidate.reason === 'PROFILE_RUNNING_CONFIRMATION')
      return this.forModalityPrompt('RUNNING_MODALITY_CONFIRMATION');
    if (candidate.reason === 'PROFILE_MODALITY_CONFIRMATION')
      return decision.profileModalityToConfirm
        ? this.forModalityPrompt(
            `MODALITY_CONFIRMATION_${decision.profileModalityToConfirm}`,
          )
        : null;
    if (candidate.reason === 'RUNNING_CAPACITY_ZERO_WALKING_OFFER')
      return this.forModalityPrompt('WALKING_OFFER');
    return this.forField(field, reason);
  }

  /** The stored cycle questionKind restores the exact question that was asked. */
  forCycle(
    field: CoachProfileAcquisitionField,
    questionKind: string,
  ): ProfileQuestionSpecification {
    const prompt = modalityPromptKind(questionKind);
    return field === CoachProfileAcquisitionField.TRAINING_MODALITY && prompt
      ? this.forModalityPrompt(prompt)
      : this.forField(field, 'MISSING_CONTEXTUAL_FIELD');
  }

  private forModalityPrompt(
    questionKind: ModalityPromptKind,
  ): ProfileQuestionSpecification {
    const base = this.forField(
      CoachProfileAcquisitionField.TRAINING_MODALITY,
      'MISSING_CONTEXTUAL_FIELD',
    );
    return Object.freeze({
      ...base,
      questionKind,
      templateCode: `PROFILE_QUESTION_TRAINING_MODALITY_${questionKind}_V${base.version}`,
    });
  }

  fromSelectedField(
    field: ProfileAcquisitionField,
    reasonCode: ProfileQuestionReason = 'MISSING_CONTEXTUAL_FIELD',
  ): ProfileQuestionSpecification | null {
    const profileField = FIELD_BRIDGE[field];
    return profileField ? this.forField(profileField, reasonCode) : null;
  }

  forField(
    field: CoachProfileAcquisitionField,
    reasonCode: ProfileQuestionReason,
  ): ProfileQuestionSpecification {
    const definition = this.registry.get(field);
    const shape = this.shape(definition.valueType, field);
    return Object.freeze({
      field,
      questionKind: shape.questionKind,
      responseType: shape.responseType,
      allowedOptions: Object.freeze(
        definition.allowedOptions.map((value) =>
          Object.freeze({ value, label: this.label(value) }),
        ),
      ),
      allowsFreeText:
        definition.allowedOptions.length === 0 ||
        field === CoachProfileAcquisitionField.PRIMARY_GOAL ||
        field === CoachProfileAcquisitionField.TRAINING_MODALITY,
      confirmationPolicy: definition.confirmationPolicy,
      reasonCode,
      version: definition.definitionVersion,
      templateCode: `PROFILE_QUESTION_${field}_V${definition.definitionVersion}`,
    });
  }

  toCollectorField(
    field: CoachProfileAcquisitionField,
  ): ProfileAcquisitionField | null {
    return REVERSE_FIELD_BRIDGE[field] ?? null;
  }

  private shape(
    valueType: CoachProfileValueType,
    field: CoachProfileAcquisitionField,
  ): {
    readonly questionKind: ProfileQuestionKind;
    readonly responseType: ProfileResponseType;
  } {
    if (field === CoachProfileAcquisitionField.TRAINING_TIME) {
      return { questionKind: 'TIME', responseType: 'TIME' };
    }
    if (field === CoachProfileAcquisitionField.MEAL_TIMES) {
      return { questionKind: 'TIME_LIST', responseType: 'TIME_LIST' };
    }
    if (valueType === CoachProfileValueType.INTEGER) {
      return { questionKind: 'INTEGER', responseType: 'INTEGER' };
    }
    if (valueType === CoachProfileValueType.BOOLEAN) {
      return { questionKind: 'BOOLEAN', responseType: 'BOOLEAN' };
    }
    if (valueType === CoachProfileValueType.TEXT_LIST) {
      return {
        questionKind:
          field === CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT ||
          field === CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS
            ? 'MULTIPLE_CHOICE'
            : 'SHORT_TEXT_LIST',
        responseType:
          field === CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT ||
          field === CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS
            ? 'OPTION_LIST'
            : 'TEXT_LIST',
      };
    }
    return { questionKind: 'SINGLE_CHOICE', responseType: 'OPTION' };
  }

  private label(value: string): string {
    return value
      .toLowerCase()
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }
}

@Injectable()
export class ProfileQuestionRealizerService {
  realize(
    specification: ProfileQuestionSpecification,
  ): RealizedProfileQuestion {
    return Object.freeze({
      field: specification.field,
      templateCode: specification.templateCode,
      templateVersion: specification.version,
      text:
        specification.questionKind === 'RUNNING_MODALITY_CONFIRMATION'
          ? 'Seu perfil está como corrida. Quer um treino de corrida? Se preferir, diga: academia, crossfit ou treino em casa.'
          : specification.questionKind === 'WALKING_OFFER'
            ? 'Para começar a correr com segurança, posso montar um plano de caminhada progressiva. Quer?'
            : (modalityConfirmationText(specification.questionKind) ??
              TEMPLATE[specification.field]),
    });
  }

  realizeConfirmation(
    specification: ProfileQuestionSpecification,
    value: RecognizedProfileValue,
  ): RealizedProfileQuestion {
    const displayValue = this.displayValue(value);

    return Object.freeze({
      field: specification.field,
      templateCode: specification.templateCode + '_CONFIRMATION',
      templateVersion: specification.version,
      text: `Só para confirmar: ${displayValue}. Posso salvar assim?`,
    });
  }

  private displayValue(value: RecognizedProfileValue): string {
    if (Array.isArray(value)) {
      return value.length === 0
        ? 'você não tem nada a registrar'
        : value.join(', ').slice(0, 400);
    }
    if (typeof value === 'boolean') {
      return value ? 'sim' : 'não';
    }
    return String(value).slice(0, 400);
  }
}

const MODALITY_WORDS: Readonly<
  Record<string, { readonly label: string; readonly offer: string }>
> = Object.freeze({
  GYM_STRENGTH: { label: 'academia', offer: 'um treino de academia' },
  HOME_WORKOUT: { label: 'treino em casa', offer: 'um treino em casa' },
  CROSSFIT: { label: 'crossfit', offer: 'um treino de crossfit' },
  CYCLING: { label: 'bike', offer: 'um treino de bike' },
  WALKING: { label: 'caminhada', offer: 'um treino de caminhada' },
  GENERAL_FITNESS: { label: 'treino funcional', offer: 'um treino funcional' },
});

/** Generic request with a saved modality: name it, ask, and offer the others. */
function modalityConfirmationText(questionKind: string): string | null {
  const kind = modalityPromptKind(questionKind);
  if (
    !kind ||
    kind === 'RUNNING_MODALITY_CONFIRMATION' ||
    kind === 'WALKING_OFFER'
  )
    return null;
  const saved = MODALITY_WORDS[modalityAcceptedByYes(kind)];
  if (!saved) return null;
  const others = [
    'academia',
    'crossfit',
    'corrida na rua',
    'treino em casa',
  ].filter((option) => option !== saved.label);
  return `Seu perfil está como ${saved.label}. Quer ${saved.offer}? Se preferir, diga: ${others.slice(0, -1).join(', ')} ou ${others.at(-1)}.`;
}
