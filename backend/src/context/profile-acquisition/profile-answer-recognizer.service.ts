import { UserGoalEngineService } from '../../automation/user-goal-engine.service';
import { isFitnessDetail, readFitnessDetail } from './fitness-detail';
import {
  isCaveatedAbsence,
  preferenceOnly,
  restrictionStatement,
} from '../dietary-statement.policy';
import { isWorkoutCurrentPlanRead } from '../../workout/v2/workout-current-plan-read.policy';
import { workoutEquipmentBaseline } from '../../workout/v2/workout-equipment-defaults';
import { isNutritionCurrentPlanRead } from '../../diet/nutrition-current-plan-read.policy';
import {
  isFullPlanReplacementRequest,
  isProductivePlanCreationRequest,
} from '../../conversation/understanding/full-plan-replacement.policy';
import {
  modalityAcceptedByYes,
  modalityPromptKind,
  type ContextualProfileConfirmation,
} from './profile-acquisition.contract';
import { Injectable } from '@nestjs/common';
import {
  CoachProfileAcquisitionField,
  CoachProfileValueType,
} from '@prisma/client';
import {
  ProfileQuestionSpecification,
  RecognizedProfileAnswer,
  RecognizedProfileConfirmation,
  RecognizedProfileValue,
} from './profile-acquisition.contract';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { quantityAnswer } from './answer-quantity';
import {
  isExplicitFoodAbsence,
  isSemanticFoodTerm,
} from '../food-preference-policy';

@Injectable()
export class ProfileAnswerRecognizerService {
  private readonly goalEngine = new UserGoalEngineService();

  constructor(private readonly registry: CoachProfileFieldRegistryService) {}

  recognize(
    specification: Pick<
      ProfileQuestionSpecification,
      'field' | 'confirmationPolicy' | 'reasonCode'
    >,
    rawAnswer: string,
  ): RecognizedProfileAnswer {
    const answer = rawAnswer
      .trim()
      .replace(/[.!?]+$/u, '')
      .trim();
    const normalized = this.normalize(answer);
    const definition = this.registry.get(specification.field);

    if (!answer) return this.result(specification, 'INVALID', 'EMPTY_ANSWER');
    if (
      /^(nao quero responder|prefiro nao dizer|nao quero dizer|passo)$/u.test(
        normalized,
      )
    ) {
      return this.result(specification, 'DECLINED', 'USER_DECLINED');
    }
    if (/^(depois|mais tarde|depois vejo|agora nao)$/u.test(normalized)) {
      return this.result(specification, 'DEFERRED', 'USER_DEFERRED');
    }
    if (/^(nao sei|nao tenho certeza|nao lembro)$/u.test(normalized)) {
      return this.result(specification, 'UNKNOWN', 'USER_DOES_NOT_KNOW');
    }

    if (
      this.isIndependentCommand(answer) &&
      !(
        normalized === 'treino em casa' &&
        (specification.field ===
          CoachProfileAcquisitionField.TRAINING_ENVIRONMENT ||
          specification.field ===
            CoachProfileAcquisitionField.TRAINING_MODALITY)
      )
    )
      return this.result(specification, 'UNRELATED', 'NOT_APPLICABLE');
    // B3: doubt ("talvez", "não sei") asks again; a hedge on a concrete value
    // ("acho que 4x") keeps the value and asks the customer to confirm it.
    // A hedged yes/no ("acho que sim") is still doubt, never a confirmation.
    const hedged =
      !this.doubtful(normalized) &&
      definition.valueType !== CoachProfileValueType.BOOLEAN &&
      /^(?:(?:eu )?acho que|provavelmente)\s+\S/u.test(normalized) &&
      !/^(?:(?:eu )?acho que|provavelmente)\s+(?:sim|nao|isso|pode ser|tanto faz)\b/u.test(
        normalized,
      );
    if (hedged)
      return this.hedgedAnswer(
        specification,
        answer.replace(/^\s*(?:(?:eu )?acho que|provavelmente)\s+/iu, ''),
      );
    if (this.ambiguous(normalized))
      return this.result(specification, 'UNKNOWN', 'AMBIGUOUS_ANSWER');
    if (
      specification.field ===
        CoachProfileAcquisitionField.TRAINING_ENVIRONMENT &&
      this.trainingEnvironments(normalized).length > 1
    )
      return this.result(specification, 'UNKNOWN', 'AMBIGUOUS_ANSWER');
    const correction = this.correctionBody(answer);
    const value = this.value(
      specification.field,
      this.normalize(correction ?? answer),
      correction ?? answer,
    );
    if (value === undefined) {
      return this.result(specification, 'UNRELATED', 'NO_DETERMINISTIC_MATCH');
    }
    if (!this.valid(value, definition.valueType, definition.allowedOptions)) {
      return this.result(specification, 'INVALID', 'VALUE_OUTSIDE_REGISTRY');
    }
    if (
      typeof value === 'number' &&
      ((definition.minimum !== undefined && value < definition.minimum) ||
        (definition.maximum !== undefined && value > definition.maximum))
    ) {
      return this.result(specification, 'INVALID', 'VALUE_OUT_OF_RANGE');
    }

    return Object.freeze({
      field: specification.field,
      disposition: 'RECOGNIZED',
      valueType: definition.valueType,
      value: Array.isArray(value) ? Object.freeze([...value]) : value,
      confidence: 'DETERMINISTIC',
      reasonCode: 'DETERMINISTIC_MATCH',
      confirmationRequired:
        specification.confirmationPolicy === 'EXPLICIT' ||
        specification.confirmationPolicy === 'ALWAYS_EXPLICIT' ||
        specification.reasonCode === 'CONFIRMATION_REQUIRED' ||
        specification.reasonCode === 'CONFLICT_RESOLUTION',
    });
  }

  /**
   * Answers to the two forced TRAINING_MODALITY questions. A plain yes answers
   * the question that was asked: walking for the offer, running for the
   * confirmation. Named modalities ("academia") still use the canonical match.
   */
  recognizeModalityPrompt(
    specification: Pick<
      ProfileQuestionSpecification,
      'field' | 'confirmationPolicy' | 'reasonCode' | 'questionKind'
    >,
    rawAnswer: string,
  ): RecognizedProfileAnswer {
    const confirmation = this.recognizeConfirmation(rawAnswer).disposition;
    if (confirmation === 'CONFIRMED')
      return Object.freeze({
        field: specification.field,
        disposition: 'RECOGNIZED',
        valueType: CoachProfileValueType.TEXT,
        // "sim" keeps exactly what was asked: walking for the offer, otherwise
        // the saved modality named in the question (running included).
        value: modalityAcceptedByYes(
          modalityPromptKind(specification.questionKind) ??
            'RUNNING_MODALITY_CONFIRMATION',
        ),
        confidence: 'DETERMINISTIC',
        reasonCode: 'DETERMINISTIC_MATCH',
        confirmationRequired: false,
      });
    if (confirmation === 'REJECTED')
      return specification.questionKind === 'WALKING_OFFER'
        ? this.result(specification, 'DECLINED', 'USER_DECLINED')
        : this.result(specification, 'UNKNOWN', 'AMBIGUOUS_ANSWER');
    return this.recognize(specification, rawAnswer);
  }

  recognizeConfirmation(rawAnswer: string): RecognizedProfileConfirmation {
    const normalized = this.normalize(rawAnswer.trim())
      .replace(/[.!?]+$/u, '')
      .trim();

    if (!normalized) {
      return this.confirmation('INVALID', 'EMPTY_CONFIRMATION');
    }
    if (
      /^(sim(?:,? (?:pode salvar|pode registrar))?|confirmo|confirmado|pode(?: salvar(?: assim)?| registrar| confirmar)?|esta certo|correto|isso(?: mesmo)?|exato|e isso)$/u.test(
        normalized,
      )
    ) {
      return this.confirmation('CONFIRMED', 'USER_CONFIRMED_VALUE');
    }
    if (
      /^(nao|nao confirmo|esta errado|incorreto|quero corrigir|corrigir)$/u.test(
        normalized,
      )
    ) {
      return this.confirmation('REJECTED', 'USER_REJECTED_VALUE');
    }
    if (/^(depois|mais tarde|agora nao)$/u.test(normalized)) {
      return this.confirmation('DEFERRED', 'USER_DEFERRED_CONFIRMATION');
    }

    return this.confirmation('UNRELATED', 'NO_DETERMINISTIC_CONFIRMATION');
  }

  recognizeContextualConfirmation(
    field: CoachProfileAcquisitionField,
    rawAnswer: string,
  ): ContextualProfileConfirmation {
    if (this.isIndependentCommand(rawAnswer)) {
      return Object.freeze({ disposition: 'NOT_APPLICABLE' });
    }
    const simple = this.recognizeConfirmation(rawAnswer);
    if (simple.disposition !== 'UNRELATED') return simple;
    const text = rawAnswer
      .trim()
      .replace(/[.!?]+$/u, '')
      .trim();
    if (this.ambiguous(this.normalize(text))) return simple;
    const correction = this.correctionBody(text);
    const positive =
      /^(?:sim|pode(?: salvar(?: assim)?| registrar| confirmar)?|isso mesmo|correto|confirmo)[,.:!\s]+(.+)$/iu.exec(
        text,
      );
    const declaration = correction ?? positive?.[1] ?? text;
    if (
      !correction &&
      !this.sensitiveDeclaration(field, this.normalize(declaration))
    )
      return simple;
    const definition = this.registry.get(field);
    const answer = this.recognize(
      {
        field,
        confirmationPolicy: definition.confirmationPolicy,
        reasonCode: 'MISSING_CONTEXTUAL_FIELD',
      },
      declaration,
    );
    if (answer.disposition !== 'RECOGNIZED' || answer.value === undefined)
      return simple;
    return Object.freeze({
      disposition:
        positive && !correction ? 'CONFIRMED_VALUE' : 'CORRECTED_VALUE',
      value: answer.value,
    });
  }

  isIndependentCommand(text: string): boolean {
    return (
      isWorkoutCurrentPlanRead(text) ||
      isNutritionCurrentPlanRead(text) ||
      isProductivePlanCreationRequest(text) ||
      isFullPlanReplacementRequest(this.normalize(text))
    );
  }

  private doubtful(text: string): boolean {
    return /\b(?:talvez|nao sei|nao tenho certeza|pode ser)\b/u.test(text);
  }

  private hedgedAnswer(
    specification: Pick<
      ProfileQuestionSpecification,
      'field' | 'confirmationPolicy' | 'reasonCode'
    >,
    rest: string,
  ): RecognizedProfileAnswer {
    const answer = this.recognize(specification, rest);
    return answer.disposition === 'RECOGNIZED'
      ? Object.freeze({ ...answer, confirmationRequired: true })
      : this.result(specification, 'UNKNOWN', 'AMBIGUOUS_ANSWER');
  }

  private ambiguous(text: string): boolean {
    return /\b(?:talvez|acho|nao sei|nao tenho certeza|provavelmente|pode ser)\b/u.test(
      text,
    );
  }

  private correctionBody(text: string): string | undefined {
    return /^(?:n[aã]o(?:[,.:!]\s*(?:na verdade\s+)?|\s+na verdade\s+)|na verdade[,:\s]+|corrigindo[,:\s]+)(.+)$/iu
      .exec(text)?.[1]
      ?.trim();
  }

  private sensitiveNoun(
    field: CoachProfileAcquisitionField,
  ): string | undefined {
    switch (field) {
      case CoachProfileAcquisitionField.ALLERGIES:
        return 'alergias?(?: alimentares?| alimentar)?';
      case CoachProfileAcquisitionField.FOOD_INTOLERANCES:
        return 'intolerancias?(?: alimentares?| alimentar)?';
      case CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS:
        return '(?:limitacoes(?: fisicas)?|limitacao(?: fisica)?|lesoes|lesao|problema(?: fisico)?)';
      case CoachProfileAcquisitionField.MEDICAL_CONDITIONS:
        return '(?:condicoes(?: medicas| de saude)?|condicao(?: medica| de saude)?|doencas?)';
      default:
        return undefined;
    }
  }

  private sensitiveDeclaration(
    field: CoachProfileAcquisitionField,
    normalized: string,
  ): boolean {
    const noun = this.sensitiveNoun(field);
    return (
      noun !== undefined &&
      new RegExp(
        '^(?:eu )?(?:(?:nao (?:tenho|possuo)(?: nenhuma?)?|tenho|possuo) )?(?:' +
          noun +
          ')\\b',
        'u',
      ).test(normalized)
    );
  }

  private sensitiveList(
    field: CoachProfileAcquisitionField,
    original: string,
  ): readonly string[] | undefined {
    const text = original
      .trim()
      .replace(/[.!?]+$/u, '')
      .trim();
    const normalized = this.normalize(text);
    const noun = this.sensitiveNoun(field);
    if (!noun) return undefined;
    const dietary =
      field === CoachProfileAcquisitionField.ALLERGIES
        ? 'ALLERGY'
        : field === CoachProfileAcquisitionField.FOOD_INTOLERANCES
          ? 'INTOLERANCE'
          : null;
    if (dietary) {
      // Neither "as far as I know, no" nor a taste is a restriction.
      if (isCaveatedAbsence(original) || preferenceOnly(original))
        return Object.freeze([]);
      const statement = restrictionStatement(original);
      if (statement?.kind === dietary && statement.foods.length)
        return Object.freeze(
          statement.foods.map((item) => {
            const code = this.normalize(item);
            return dietary === 'INTOLERANCE' &&
              (code === 'lactose' || code === 'gluten')
              ? code.toUpperCase()
              : item;
          }),
        );
    }
    const absence = new RegExp(
      '^(?:eu )?(?:nao|nada|nenhuma?|nao (?:tenho|possuo)(?: nenhuma?)?)(?: ' +
        noun +
        ')?$',
      'u',
    );
    if (absence.test(normalized)) return Object.freeze([]);
    if (
      this.registry
        .all()
        .some(
          (definition) =>
            definition.field !== field &&
            this.sensitiveDeclaration(definition.field, normalized),
        )
    )
      return undefined;
    if (
      /^(?:eu )?nao\b/u.test(normalized) ||
      this.ambiguous(normalized) ||
      /^(?:sim|tenho|possuo|claro|correto)$/u.test(normalized)
    )
      return undefined;
    let names = text.replace(/^(?:eu\s+)?(?:tenho|possuo)\s+/iu, '');
    if (field === CoachProfileAcquisitionField.ALLERGIES)
      names = names.replace(
        /^(?:alergias?(?:\s+alimentar(?:es)?)?|(?:eu\s+)?sou\s+al[eé]rgic[oa])\s+(?:a|ao|aos|à)\s+/iu,
        '',
      );
    if (field === CoachProfileAcquisitionField.FOOD_INTOLERANCES) {
      names = names.replace(
        /^(?:(?:eu\s+)?(?:tenho|possuo)\s+)?intoler[aâ]ncia(?:s)?(?:\s+alimentar(?:es)?)?\s+(?:a|ao|aos|à)\s+/iu,
        '',
      );
      return this.textList(names)?.map((item) => {
        const normalizedItem = this.normalize(item);
        return normalizedItem === 'lactose'
          ? 'LACTOSE'
          : normalizedItem === 'gluten'
            ? 'GLUTEN'
            : item;
      });
    }
    return this.textList(names);
  }

  private value(
    field: CoachProfileAcquisitionField,
    normalized: string,
    original: string,
  ): RecognizedProfileValue | undefined {
    const definition = this.registry.get(field);
    if (
      definition.valueType === CoachProfileValueType.TEXT &&
      definition.allowedOptions.includes(original.toUpperCase())
    )
      return original.toUpperCase();
    if (
      definition.valueType === CoachProfileValueType.TEXT_LIST &&
      definition.allowedOptions.length > 0
    ) {
      const codes = original
        .split(/[,;]|\s+e\s+/iu)
        .map((item) => item.trim().toUpperCase());
      if (codes.every((code) => definition.allowedOptions.includes(code)))
        return Object.freeze([...new Set(codes)]);
    }
    if (isFitnessDetail(field)) return readFitnessDetail(field, original);
    switch (field) {
      case CoachProfileAcquisitionField.PRIMARY_GOAL: {
        if (
          /\b(?:nao|sem|nunca)\b/u.test(normalized) ||
          /\?$/u.test(original.trim())
        )
          return undefined;
        const goal = this.goalEngine.resolveCurrentMessage(original, true);
        return goal.status === 'RESOLVED' ? goal.primaryGoal : undefined;
      }
      case CoachProfileAcquisitionField.TRAINING_MODALITY:
        return this.affirmedModality(normalized);
      case CoachProfileAcquisitionField.TRAINING_EXPERIENCE:
        // "nunca treinei" is itself the answer; any other negated clause
        // ("não sou iniciante") never becomes the level it denies.
        if (/\bnunca (?:treinei|fiz academia|malhei)\b/u.test(normalized))
          return 'BEGINNER';
        return this.first(this.affirmedText(normalized), [
          ['BEGINNER', /iniciante|comecando/],
          ['INTERMEDIATE', /intermediari/],
          ['ADVANCED', /avancad/],
        ]);
      case CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS:
        return this.sensitiveList(field, original);
      case CoachProfileAcquisitionField.WEEKLY_FREQUENCY:
        return (
          this.integer(
            normalized,
            '(?:vez(?:es)?|dias?)(?: (?:por|na|pela) semana)?',
          ) ?? quantityAnswer(normalized, 'PER_WEEK')
        );
      case CoachProfileAcquisitionField.DESIRED_MEAL_COUNT:
        return this.integer(normalized, 'refeicoes?(?: (?:por|ao) dia)?');
      case CoachProfileAcquisitionField.SESSION_DURATION_MINUTES:
        return (
          this.duration(normalized) ?? quantityAnswer(normalized, 'MINUTES')
        );
      case CoachProfileAcquisitionField.TRAINING_ENVIRONMENT:
        return this.trainingEnvironments(normalized)[0];
      case CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT:
        return this.equipment(normalized);
      case CoachProfileAcquisitionField.PERCEIVED_CONDITIONING:
        return this.first(normalized, [
          ['LOW', /baixo|ruim|fraco/],
          ['MODERATE', /moderado|medio|razoavel/],
          ['HIGH', /alto|bom|otimo/],
        ]);
      case CoachProfileAcquisitionField.PREFERRED_INTENSITY:
        return this.first(normalized, [
          ['LIGHT', /leve/],
          ['MODERATE', /moderad/],
          ['HIGH', /intens|alta|forte/],
        ]);
      case CoachProfileAcquisitionField.CARDIO_AVAILABILITY:
      case CoachProfileAcquisitionField.RETURNING_AFTER_BREAK:
        return this.boolean(normalized);
      case CoachProfileAcquisitionField.TRAINING_FORMAT_PREFERENCE:
        return this.first(normalized, [
          ['INDIVIDUAL', /sozinh|individual/],
          ['GROUP', /grupo|coletiv/],
          ['FLEXIBLE', /tanto faz|flexivel|qualquer/],
        ]);
      case CoachProfileAcquisitionField.EATING_PATTERN:
        return this.first(normalized, [
          ['VEGAN', /vegan/],
          ['VEGETARIAN', /vegetarian/],
          ['PESCATARIAN', /pescetarian|pescatarian/],
          ['FLEXITARIAN', /flexitarian/],
          ['OMNIVORE', /onivor|como de tudo/],
        ]);
      case CoachProfileAcquisitionField.FOOD_INTOLERANCES:
      case CoachProfileAcquisitionField.ALLERGIES:
      case CoachProfileAcquisitionField.MEDICAL_CONDITIONS:
        return this.sensitiveList(field, original);
      case CoachProfileAcquisitionField.DECLARED_FOOD_PREFERENCES:
      case CoachProfileAcquisitionField.DECLARED_FOOD_REJECTIONS: {
        if (isExplicitFoodAbsence(original)) return Object.freeze([]);
        const foods = this.textList(
          original.replace(
            field === CoachProfileAcquisitionField.DECLARED_FOOD_REJECTIONS
              ? /^(?:n[aã]o gosto de|prefiro evitar|evito)\s+/iu
              : /^(?:gosto de|prefiro)\s+/iu,
            '',
          ),
        );
        return foods?.every(isSemanticFoodTerm) ? foods : undefined;
      }
      case CoachProfileAcquisitionField.FOOD_BUDGET_LEVEL:
        return this.first(normalized, [
          ['LOW', /baixo|econom|barat/],
          ['MODERATE', /moderad|medio/],
          ['FLEXIBLE', /flexivel|sem limite|tranquilo/],
          ['NOT_INFORMED', /nao informar|prefiro nao/],
        ]);
      case CoachProfileAcquisitionField.COOKING_AVAILABILITY:
        return this.first(normalized, [
          ['NONE', /nenhum|nao cozinho|sem tempo/],
          ['LOW', /pouco|baixa/],
          ['MODERATE', /moderad|medio/],
          ['HIGH', /bastante|alta|cozinho todo dia/],
        ]);
      case CoachProfileAcquisitionField.EATING_OUT_FREQUENCY:
        return this.first(normalized, [
          ['RARELY', /raramente|quase nunca/],
          ['SOMETIMES', /as vezes|algumas vezes/],
          ['FREQUENTLY', /frequentemente|muitas vezes/],
          ['MOST_MEALS', /maioria|quase todas|todo dia/],
        ]);
      case CoachProfileAcquisitionField.REPORTED_HYDRATION:
        return this.first(normalized, [
          ['LOW', /baixa|pouca|bebo pouco/],
          ['ADEQUATE', /adequada|boa|suficiente/],
          ['HIGH', /alta|muita|bebo bastante/],
          ['NOT_INFORMED', /nao informar/],
        ]);
      case CoachProfileAcquisitionField.REPORTED_SUPPLEMENTATION:
        if (this.explicitNone(normalized)) return Object.freeze([]);
        return this.textList(original);
      case CoachProfileAcquisitionField.MEAL_TIMES:
        return this.times(normalized);
      case CoachProfileAcquisitionField.TRAINING_TIME:
        return this.times(normalized)[0];
      case CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS:
        return this.weekdays(normalized);
      case CoachProfileAcquisitionField.DAILY_TRAINING_WINDOWS:
        return this.textList(original);
      case CoachProfileAcquisitionField.TARGET_DISTANCE:
        return this.distanceMeters(normalized);
      case CoachProfileAcquisitionField.CURRENT_RUNNING_DISTANCE:
        return this.runningCapacityMeters(normalized);
    }
  }

  /** Current capacity: 0 is a real answer ("ainda não corro"); minutes are not km. */
  private runningCapacityMeters(value: string): number | undefined {
    if (
      /^(?:0+(?:[,.]0+)?\s*(?:km|quilometros?|kilometros?|m|metros?)?|zero|nada|nenhum|nenhuma|(?:eu )?(?:ainda )?nao (?:consigo|corro)(?: correr)?(?: nada)?(?: ainda)?)$/u.test(
        value,
      )
    )
      return 0;
    return this.distanceMeters(value);
  }

  private distanceMeters(value: string): number | undefined {
    const match = value.match(
      /(?:^|\s)(\d+(?:[,.]\d+)?)\s*(km|quilometros?|kilometros?|m|metros?)(?:\s|$)/u,
    );
    if (!match) return undefined;
    const amount = Number(match[1].replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0) return undefined;
    const meters =
      match[2] === 'km' ||
      match[2].startsWith('kilo') ||
      match[2].startsWith('quilo')
        ? amount * 1000
        : amount;
    return Number.isInteger(meters) ? meters : undefined;
  }

  private valid(
    value: RecognizedProfileValue,
    valueType: CoachProfileValueType,
    options: readonly string[],
  ): boolean {
    if (valueType === CoachProfileValueType.INTEGER) {
      return typeof value === 'number' && Number.isInteger(value);
    }
    if (valueType === CoachProfileValueType.BOOLEAN) {
      return typeof value === 'boolean';
    }
    if (valueType === CoachProfileValueType.TEXT_LIST) {
      return (
        Array.isArray(value) &&
        value.every(
          (item) =>
            typeof item === 'string' &&
            item.length > 0 &&
            (options.length === 0 || options.includes(item)),
        )
      );
    }
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      (options.length === 0 || options.includes(value))
    );
  }

  private result(
    specification: Pick<
      ProfileQuestionSpecification,
      'field' | 'confirmationPolicy' | 'reasonCode'
    >,
    disposition: RecognizedProfileAnswer['disposition'],
    reasonCode: string,
  ): RecognizedProfileAnswer {
    return Object.freeze({
      field: specification.field,
      disposition,
      valueType: this.registry.get(specification.field).valueType,
      confidence: 'DETERMINISTIC',
      reasonCode,
      confirmationRequired: false,
    });
  }

  private confirmation(
    disposition: RecognizedProfileConfirmation['disposition'],
    reasonCode: string,
  ): RecognizedProfileConfirmation {
    return Object.freeze({
      disposition,
      confidence: 'DETERMINISTIC',
      reasonCode,
    });
  }

  private first(
    value: string,
    options: readonly (readonly [string, RegExp])[],
  ): string | undefined {
    return options.find((option) => option[1].test(value))?.[0];
  }

  private integer(value: string, unit = 'min(?:utos?)?'): number | undefined {
    const words: Readonly<Record<string, number>> = {
      uma: 1,
      um: 1,
      duas: 2,
      dois: 2,
      tres: 3,
      quatro: 4,
      cinco: 5,
      seis: 6,
      sete: 7,
      oito: 8,
    };
    const pattern = new RegExp(
      '^(?:(?:eu )?(?:treino|treinar|consigo(?: treinar)?|posso(?: treinar)?|da pra(?: treinar)?|da para(?: treinar)?|sao|faco|como) )?(-?\\d+|uma|um|duas|dois|tres|quatro|cinco|seis|sete|oito)(?: ' +
        unit +
        ')?$',
      'u',
    );
    const match = pattern.exec(
      value
        .replace(/^(?:umas|uns|cerca de|aproximadamente|mais ou menos) /u, '')
        .replace(/^(\d+)\s*x$/u, '$1'),
    );
    if (!match) return undefined;
    return words[match[1]] ?? Number(match[1]);
  }

  /** Resolve affirmative clauses independently; a negated mention cannot win
   * over another environment, and multiple positive environments need clarification. */
  private trainingEnvironments(text: string): readonly string[] {
    const clauses = text.split(
      /[,;.!?]|\b(?:mas|porem)\b|\s+e\s+(?=(?:eu\s+)?(?:treino|corro|vou|faco|em|na|no)\b)/u,
    );
    const environments = new Set<string>();
    for (const clause of clauses.map((part) => part.trim())) {
      if (/\b(?:nao|nunca|sem|se)\b/u.test(clause)) continue;
      if (
        !/^(?:(?:eu )?(?:treino|corro|faco|vou treinar)\b|minha academia\b|(?:em |na |no |ao |num |numa |dentro de (?:um |uma )?)?(?:academia|casa|home|box|crossfit|pista|trilha|estrada|rua|ar livre|parque|indoor|fechado)\b)/u.test(
          clause,
        )
      )
        continue;
      const mentions: readonly (readonly [string, RegExp])[] = [
        ['CROSSFIT_BOX', /\b(?:box|crossfit)\b/u],
        [
          'LIMITED_GYM',
          /\bacademia (?:e )?(?:pequena|limitada)\b|\bacademia (?:do|de|da) (?:predio|condominio|hotel|empresa|trabalho)\b/u,
        ],
        ['FULL_GYM', /\bacademia\b/u],
        ['HOME', /\b(?:casa|home)\b/u],
        ['TRACK', /\bpista\b/u],
        ['TRAIL', /\btrilha\b/u],
        ['ROAD', /\b(?:estrada|rua)\b/u],
        ['OUTDOOR', /\b(?:ar livre|parque)\b/u],
        ['INDOOR', /\b(?:indoor|fechado)\b/u],
      ];
      for (const [environment, pattern] of mentions) {
        if (!pattern.test(clause)) continue;
        if (
          environment === 'FULL_GYM' &&
          /\bacademia (?:e )?(?:pequena|limitada)\b|\bacademia (?:do|de|da) (?:predio|condominio|hotel|empresa|trabalho)\b/u.test(
            clause,
          )
        )
          continue;
        // "box de crossfit" is one place, not two environments.
        if (environment === 'FULL_GYM' && /\b(?:box|crossfit)\b/u.test(clause))
          continue;
        environments.add(environment);
      }
    }
    return [...environments];
  }

  private duration(value: string): number | undefined {
    const duration = value
      .replace(
        /^(?:eu )?(?:tenho|consigo|posso|da pra|da para|seria|sao)\s+/u,
        '',
      )
      .replace(
        /^(?:mais ou menos|uns|umas|cerca de|aproximadamente|por volta de)\s+/u,
        '',
      )
      .replace(/^(?:uns|umas)\s+/u, '')
      .trim();
    if (/^meia hora$/u.test(duration)) return 30;
    const words: Readonly<Record<string, number>> = {
      uma: 1,
      um: 1,
      duas: 2,
      dois: 2,
    };
    const hoursAndMinutes =
      /^(\d+|uma|um|duas|dois)\s*(?:h|hora|horas)(?:\s*(?:e\s*)?(\d{1,2})(?:\s*min(?:utos?)?)?|\s+e\s+meia)?$/u.exec(
        duration,
      );
    if (hoursAndMinutes) {
      const hours = words[hoursAndMinutes[1]] ?? Number(hoursAndMinutes[1]);
      const minutes = hoursAndMinutes[2]
        ? Number(hoursAndMinutes[2])
        : /\be meia$/u.test(duration)
          ? 30
          : 0;
      return minutes < 60 ? hours * 60 + minutes : undefined;
    }
    const hours = /^(\d+(?:[.,]\d+)?)\s*(?:hora|horas|h)$/u.exec(duration);
    if (hours) return Math.round(Number(hours[1].replace(',', '.')) * 60);
    return this.integer(duration);
  }

  private boolean(value: string): boolean | undefined {
    if (
      /^(?:sim|consigo|tenho(?: sim)?|possuo|claro|correto|estou|com certeza)$/u.test(
        value,
      )
    )
      return true;
    if (/^(?:nao(?: tenho| possuo| consigo| estou)?|nenhuma?)$/u.test(value))
      return false;
    return undefined;
  }

  private equipment(value: string): readonly string[] | undefined {
    if (
      /nao tenho equipamento|sem equipamento|nenhum equipamento/u.test(value)
    ) {
      return Object.freeze(['BODYWEIGHT']);
    }
    if (
      /(?:todos os equipamentos|todos os aparelhos|todos) (?:de|da|em) uma academia(?: comum| completa)?|academia completa/u.test(
        value,
      )
    ) {
      const baseline = workoutEquipmentBaseline('FULL_GYM');
      return baseline?.status === 'INFERRED' ? baseline.value : undefined;
    }
    const options: readonly (readonly [string, RegExp])[] = [
      ['DUMBBELL', /halter/],
      ['RESISTANCE_BAND', /elastic|faixa/],
      ['BARBELL', /barra/],
      ['KETTLEBELL', /kettlebell/],
      ['MACHINE', /maquina/],
      ['CABLE', /cabo|polia/],
      ['BENCH', /banco/],
      ['PULL_UP_BAR', /barra fixa/],
      ['BIKE', /bike|bicicleta/],
      ['TREADMILL', /esteira/],
      ['ROW_ERGOMETER', /remo/],
      ['BODYWEIGHT', /peso do corpo/],
    ];
    // "não tenho halteres, só elástico": a negated clause removes, never adds.
    const { affirmed, denied } = this.polarMentions(value, (clause) =>
      options
        .filter(([, pattern]) => pattern.test(clause))
        .map(([code]) => code),
    );
    const matches = [...affirmed].filter((code) => !denied.has(code));
    return matches.length > 0 ? Object.freeze([...matches].sort()) : undefined;
  }

  private weekdays(value: string): readonly string[] | undefined {
    const order = [
      'MONDAY',
      'TUESDAY',
      'WEDNESDAY',
      'THURSDAY',
      'FRIDAY',
      'SATURDAY',
      'SUNDAY',
    ] as const;
    const names = [
      'segunda',
      'terca',
      'quarta',
      'quinta',
      'sexta',
      'sabado',
      'domingo',
    ] as const;
    const mentioned = (clause: string): readonly string[] => {
      const days = new Set<string>();
      if (
        /\b(?:todos os dias|todo dia|qualquer dia)\b|^(?:(?:eu )?(?:posso|consigo|treino)\s+)?todos$/u.test(
          clause,
        )
      )
        order.forEach((day) => days.add(day));
      if (/\b(?:fim|fins|final|finais) de semana\b/u.test(clause)) {
        days.add('SATURDAY');
        days.add('SUNDAY');
      }
      if (/\b(?:dias? de semana|dias? uteis|durante a semana)\b/u.test(clause))
        order.slice(0, 5).forEach((day) => days.add(day));
      // "segunda a sexta" is the whole span, not its two ends.
      for (const range of clause.matchAll(
        /\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?\s+(?:a|ate)\s+(?:a\s+)?(segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/gu,
      )) {
        const start = names.indexOf(range[1] as (typeof names)[number]);
        const end = names.indexOf(range[2] as (typeof names)[number]);
        if (start >= 0 && end >= start)
          order.slice(start, end + 1).forEach((day) => days.add(day));
      }
      names.forEach((name, index) => {
        if (new RegExp(`\\b${name}`, 'u').test(clause)) days.add(order[index]);
      });
      // Abbreviations ("seg, qua e sex") count only in a list of days, so a
      // verb such as "ter" is never read as Tuesday.
      const abbreviations = [
        ...value.matchAll(/\b(seg|ter|qua|qui|sex|sab|dom)\b/gu),
      ];
      if (abbreviations.length >= 2)
        for (const [abbreviation] of clause.matchAll(
          /\b(?:seg|ter|qua|qui|sex|sab|dom)\b/gu,
        ))
          days.add(
            order[names.findIndex((name) => name.startsWith(abbreviation))],
          );
      return [...days];
    };
    // "não posso segunda; terça e quinta posso": denied days never enter.
    const { affirmed, denied } = this.polarMentions(value, mentioned);
    const days = order.filter((day) => affirmed.has(day) && !denied.has(day));
    return days.length > 0 ? Object.freeze(days) : undefined;
  }

  private times(value: string): readonly string[] {
    const words: Readonly<Record<string, number>> = {
      uma: 1,
      duas: 2,
      tres: 3,
      quatro: 4,
      cinco: 5,
      seis: 6,
      sete: 7,
      oito: 8,
      nove: 9,
      dez: 10,
      onze: 11,
      doze: 12,
    };
    const times: string[] = [];
    if (/\bmeio[ -]dia\b/u.test(value)) times.push('12:00');
    if (/\bmeia[ -]noite\b/u.test(value)) times.push('00:00');
    for (const match of value.matchAll(
      /(?<![\d:])(?:(?:as|a)\s+)?(\d{1,2}|uma|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)(?:\s*(?:h|:)\s*(\d{2})(?!\d)|\s*h(?:oras?)?(?![a-z]))?(\s+e\s+meia)?(?:\s+(?:da|de)\s+(manha|tarde|noite|madrugada))?(?!\d)/gu,
    )) {
      const raw = match[1];
      const isWord = raw in words;
      // A spelled number is a time only with a time marker ("às sete", "sete da noite").
      if (
        isWord &&
        !/^(?:as|a)\s/u.test(match[0]) &&
        !/(?:h|:|horas?|meia|manha|tarde|noite|madrugada)/u.test(
          match[0].slice(raw.length),
        )
      )
        continue;
      let hour = isWord ? words[raw] : Number(raw);
      const minute = match[2] ? Number(match[2]) : match[3] ? 30 : 0;
      const period = match[4];
      if ((period === 'tarde' || period === 'noite') && hour < 12) hour += 12;
      if (hour > 23 || minute > 59) continue;
      times.push(
        `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      );
    }
    return Object.freeze([...new Set(times)]);
  }

  private textList(value: string): readonly string[] | undefined {
    const normalized = value
      .split(/,|;|\s+e\s+/iu)
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .map((item) => item.slice(0, 120));
    return normalized.length > 0
      ? Object.freeze([...new Set(normalized)])
      : undefined;
  }

  /** A comma can continue a denied list. Only an explicit affirmative clause
   * or a contrast reopens affirmation; "menos/exceto" open a denial. */
  private polarMentions(
    value: string,
    mentioned: (clause: string) => readonly string[],
  ): { readonly affirmed: Set<string>; readonly denied: Set<string> } {
    const affirmed = new Set<string>();
    const denied = new Set<string>();
    let denying = false;
    for (const clause of value
      .split(/[,;.!?]|(?=\b(?:mas|porem|menos|exceto|tirando)\b)/u)
      .map((part) => part.trim())
      .filter(Boolean)) {
      const explicitDenial =
        /\b(?:nao|sem|nunca|nem|menos|exceto|tirando)\b/u.test(clause);
      const explicitAffirmation =
        /^(?:mas|porem)\b/u.test(clause) ||
        /^(?:eu\s+)?(?:so|somente|apenas|com)\b/u.test(clause) ||
        /\b(?:tenho|possuo|uso|utilizo|disponho|posso|consigo|poderei|treino|disponivel|disponiveis|livre|livres|sim)\b/u.test(
          clause,
        );
      if (explicitDenial) denying = true;
      else if (explicitAffirmation) denying = false;
      const target = denying ? denied : affirmed;
      for (const item of mentioned(clause)) target.add(item);
    }
    return { affirmed, denied };
  }

  private affirmedModality(text: string): string | undefined {
    const affirmed = this.affirmedText(text);
    const options: readonly [string, RegExp][] = [
      ['GYM_STRENGTH', /\b(?:academia|musculacao|forca)\b/u],
      ['HOME_WORKOUT', /\b(?:casa|home)\b/u],
      ['RUNNING', /\b(?:corrida|correr)\b/u],
      ['CYCLING', /\b(?:bike|bicicleta|ciclismo)\b/u],
      ['CROSSFIT', /\b(?:crossfit|box)\b/u],
      ['WALKING', /\b(?:caminhada|caminhar)\b/u],
      ['GENERAL_FITNESS', /\b(?:funcional|condicionamento geral)\b/u],
    ];
    const matches = options.filter(([, pattern]) => pattern.test(affirmed));
    return matches.length === 1 ? matches[0][0] : undefined;
  }

  private affirmedText(value: string): string {
    return value
      .split(/[,;.!?]|\b(?:mas|porem)\b/u)
      .map((part) => part.trim())
      .filter((part) => part && !/\b(?:nao|nunca|nem)\b/u.test(part))
      .join('; ');
  }

  private explicitNone(value: string): boolean {
    return /^(?:nao|nada|nenhum(?:a)?(?: alergia(?: alimentar)?s?| intolerancia(?: alimentar)?s?)?|nao tenho(?: nenhum(?:a)?| alergia(?: alimentar)?s?| intolerancia(?: alimentar)?s?)?|nao uso(?: suplementos?)?)$/u.test(
      value,
    );
  }

  private normalize(value: string): string {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }
}
