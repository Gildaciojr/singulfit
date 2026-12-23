import { Injectable, Optional } from '@nestjs/common';
import { ProfileAcquisitionAuthorizationService } from '../../context/profile-acquisition/profile-acquisition-authorization.service';
import { PROFILE_ACQUISITION_MODE } from '../../context/profile-acquisition/profile-acquisition.contract';
import {
  CoachProfileAcquisitionField as Field,
  CoachProfileValueSource,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { ProfileAcquisitionField } from '../../context/coach-adaptive-profile-collector.contract';
import { CoachProfileFieldRegistryService } from '../../context/profile-acquisition/coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from '../../context/profile-acquisition/profile-answer-recognizer.service';
import {
  CoachProfileMutationCommandFactoryService,
  CoachProfileMutationService,
} from '../../context/profile-acquisition/coach-profile-mutation.service';
import { ProfileAcquisitionOperationalConfigService } from '../../context/profile-acquisition/profile-acquisition-operational-config.service';
import { ProfileAcquisitionInternalEligibilityService } from '../../context/profile-acquisition/profile-acquisition-internal-eligibility.service';
import { ProfileAcquisitionInternalRolloutService } from '../../context/profile-acquisition/profile-acquisition-internal-rollout.service';
import {
  ConversationPlanReferenceService,
  type ConversationPlanReferenceInput,
} from '../understanding/conversation-plan-reference.service';
import { ConversationMessageNormalizerService } from '../understanding/conversation-message-normalizer.service';
import {
  isCaveatedAbsence,
  namedFoods,
  preferenceOnly,
  restrictionQuestion,
  restrictionStatement,
  type RestrictionStatement,
} from '../../context/dietary-statement.policy';

type Declaration = Readonly<{
  field: Field & ProfileAcquisitionField;
  value: string;
  casual: boolean;
}>;
export const FOOD_PREFERENCE_CONFIRMATION =
  'Você quer registrar essa preferência para os próximos planos ou usá-la apenas nesta conversa?';
const OLD_CONFIRMATION =
  'Você quer trocar esse alimento em uma refeição do plano ou registrar essa preferência para os próximos planos?';
const PROFILE_CONFIRMATION =
  'Essa informação precisa de confirmação específica no perfil. Você quer seguir por esse fluxo?';
const CLARIFY =
  'Qual preferência pessoal você quer registrar? Diga a informação e confirme que deseja mantê-la no perfil.';

/** Resolves consent to a supported profile update; all writes remain in the canonical writer. */
@Injectable()
export class ConversationProfileConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: CoachProfileFieldRegistryService,
    private readonly recognizer: ProfileAnswerRecognizerService,
    private readonly factory: CoachProfileMutationCommandFactoryService,
    private readonly writer: CoachProfileMutationService,
    private readonly config: ProfileAcquisitionOperationalConfigService,
    private readonly eligibility: ProfileAcquisitionInternalEligibilityService,
    private readonly rollout: ProfileAcquisitionInternalRolloutService,
    private readonly references: ConversationPlanReferenceService,
    @Optional()
    private readonly authorization?: ProfileAcquisitionAuthorizationService,
  ) {}

  accepts(text: string): boolean {
    return (
      this.consent(text) !== null ||
      restrictionStatement(text) !== null ||
      this.declaration(text) !== null
    );
  }

  /** "sim", "não, só não gosto" or a food name right after our own question. */
  async awaitsDietaryAnswer(
    input: ConversationPlanReferenceInput,
  ): Promise<boolean> {
    const inbound = await this.prisma.message.findFirst({
      where: {
        id: input.messageId,
        conversationId: input.conversationId,
        conversation: { userId: input.userId },
        direction: 'INBOUND',
        type: 'TEXT',
      },
      select: {
        content: true,
        timestamp: true,
        replyToExternalMessageId: true,
      },
    });
    if (!inbound || inbound.replyToExternalMessageId) return false;
    const answer = this.dietaryAnswer(inbound.content);
    if (!answer) return false;
    return (await this.openQuestion(input, inbound.timestamp)) !== null;
  }

  private dietaryAnswer(
    text: string,
  ):
    | { type: 'YES' }
    | { type: 'NO' }
    | { type: 'CAVEAT' }
    | { type: 'TASTE'; food: string }
    | { type: 'FOODS'; foods: readonly string[] }
    | null {
    if (text.includes('?')) return null;
    if (isCaveatedAbsence(text)) return { type: 'CAVEAT' };
    const taste = preferenceOnly(text);
    if (taste) return { type: 'TASTE', food: taste.food };
    const confirmation =
      this.recognizer.recognizeConfirmation(text).disposition;
    if (confirmation === 'CONFIRMED') return { type: 'YES' };
    if (confirmation === 'REJECTED') return { type: 'NO' };
    const foods = namedFoods(text);
    return foods ? { type: 'FOODS', foods } : null;
  }

  /** The restriction question we asked last and have not had answered. */
  private async openQuestion(
    input: ConversationPlanReferenceInput,
    before: Date,
  ): Promise<RestrictionStatement | null> {
    const previous = await this.prisma.message.findMany({
      where: {
        conversationId: input.conversationId,
        conversation: { userId: input.userId },
        direction: 'INBOUND',
        timestamp: { lt: before },
      },
      select: { content: true, timestamp: true },
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
      take: 4,
    });
    const [first] = previous;
    if (!first || before.getTime() - first.timestamp.getTime() > 24 * 3600000)
      return null;
    const assistant = await this.references.recentAssistant({
      ...input,
      referenceDate: before,
      afterDate: first.timestamp,
    });
    if (!assistant) return null;
    // The question may have been repeated after an unclear answer.
    for (const [index, message] of previous.entries()) {
      let statement = restrictionStatement(message.content);
      const older = previous[index + 1];
      if (!statement && older) {
        const asked = restrictionStatement(older.content);
        const foods = namedFoods(message.content);
        if (asked && !asked.foods.length && foods)
          statement = { ...asked, foods };
      }
      if (statement && assistant === restrictionQuestion(statement))
        return statement;
    }
    return null;
  }

  private async resolveDietaryAnswer(
    input: ConversationPlanReferenceInput,
    statement: RestrictionStatement,
    answer: NonNullable<ReturnType<typeof this.dietaryAnswer>>,
    at: Date,
  ): Promise<string> {
    const what = statement.kind === 'ALLERGY' ? 'alergia' : 'intolerância';
    if (!statement.foods.length)
      return answer.type === 'FOODS'
        ? restrictionQuestion({ ...statement, foods: answer.foods })
        : `Sem problema. Não registrei nenhuma ${what}. Quando souber o alimento, é só me dizer.`;
    if (answer.type === 'CAVEAT')
      return `Certo, não registrei essa ${what}. Como você disse “que eu saiba”, também não marquei como ausência confirmada. Se notar alguma reação, me avise.`;
    if (answer.type === 'NO') return `Certo, não registrei essa ${what}.`;
    if (answer.type === 'TASTE') {
      const saved = await this.save(
        input,
        Field.DECLARED_FOOD_REJECTIONS,
        [answer.food],
        at,
      );
      return saved
        ? `Certo: não registrei como ${what}. Anotei que você não gosta de ${answer.food} e vou considerar isso nos próximos planos.`
        : `Certo, não registrei como ${what}. Não consegui salvar a preferência agora.`;
    }
    if (answer.type !== 'YES') return restrictionQuestion(statement);
    const field =
      statement.kind === 'ALLERGY' ? Field.ALLERGIES : Field.FOOD_INTOLERANCES;
    const prefix =
      statement.kind === 'ALLERGY'
        ? 'tenho alergia a '
        : 'tenho intolerância a ';
    const recognized = this.recognizer.recognize(
      {
        field,
        confirmationPolicy: this.registry.get(field).confirmationPolicy,
        reasonCode: 'MISSING_CONTEXTUAL_FIELD',
      },
      prefix + statement.foods.join(', '),
    );
    const values =
      recognized.disposition === 'RECOGNIZED' && Array.isArray(recognized.value)
        ? (recognized.value as string[])
        : null;
    if (!values || !(await this.save(input, field, values, at)))
      return `Não consegui salvar essa ${what} agora, então ela ainda não está no seu perfil. Evite o alimento e tente confirmar de novo em instantes.`;
    const names = statement.foods.join(', ');
    return `Registrei sua ${what} a ${names}. Vou considerar nos próximos planos.${
      statement.substitution
        ? ` O plano atual não foi alterado automaticamente: não consuma ${names} e, se quiser um plano novo sem isso, é só pedir.`
        : ''
    }`;
  }

  /** Adds to what is already known; an earlier restriction is never dropped. */
  private async save(
    input: ConversationPlanReferenceInput,
    field: Field & ProfileAcquisitionField,
    added: readonly string[],
    at: Date,
  ): Promise<boolean> {
    const current = await this.prisma.coachProfileFieldValue.findFirst({
      where: { userId: input.userId, field, isActive: true },
      orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
    });
    const nutrition =
      field === Field.ALLERGIES
        ? await this.prisma.nutritionProfile.findUnique({
            where: { userId: input.userId },
            select: { allergies: true },
          })
        : null;
    const onboarding = Array.isArray(nutrition?.allergies)
      ? nutrition.allergies.flatMap((item) => {
          const name =
            typeof item === 'string'
              ? item
              : (item as { description?: unknown })?.description;
          return typeof name === 'string' ? [name] : [];
        })
      : [];
    const known = Array.isArray(current?.textListValue)
      ? current.textListValue.filter(
          (item): item is string => typeof item === 'string',
        )
      : [];
    const values = [
      ...new Map(
        [...onboarding, ...known, ...added].map((item) => [
          this.fold(item),
          item,
        ]),
      ).values(),
    ];
    const command = this.factory.create({
      userId: input.userId,
      answer: {
        field,
        disposition: 'RECOGNIZED',
        valueType: this.registry.get(field).valueType,
        value: values,
        confidence: 'DETERMINISTIC',
        reasonCode: 'DETERMINISTIC_MATCH',
        confirmationRequired: false,
      },
      source: CoachProfileValueSource.USER_CONFIRMED,
      referenceDate: at.toISOString(),
      sourceOperationKey: `conversation-dietary:${input.userId}:${input.conversationId}:${input.messageId}`,
      reason: 'PROFILE_UPDATE',
    });
    if (!command) return false;
    const result = await this.writer.execute(command);
    if (
      !['CREATED', 'UPDATED', 'UNCHANGED', 'DUPLICATE'].includes(result.status)
    )
      return false;
    // The onboarding list is read together with this one; keep them equal.
    if (nutrition)
      await this.prisma.nutritionProfile.update({
        where: { userId: input.userId },
        data: {
          allergies: values.map((description) => ({
            type: 'ALLERGY',
            description,
          })),
        },
      });
    return true;
  }

  async process(input: ConversationPlanReferenceInput): Promise<string | null> {
    try {
      return await this.resolve(input);
    } catch {
      return 'Não consegui confirmar o registro dessa informação com segurança. Tente novamente em instantes.';
    }
  }

  private async resolve(
    input: ConversationPlanReferenceInput,
  ): Promise<string | null> {
    const inbound = await this.prisma.message.findFirst({
      where: {
        id: input.messageId,
        conversationId: input.conversationId,
        conversation: { userId: input.userId },
        direction: 'INBOUND',
        type: 'TEXT',
      },
      select: {
        id: true,
        content: true,
        timestamp: true,
        replyToExternalMessageId: true,
        conversation: { select: { id: true, userId: true } },
      },
    });
    if (
      !inbound ||
      inbound.id !== input.messageId ||
      inbound.conversation.userId !== input.userId ||
      inbound.conversation.id !== input.conversationId ||
      inbound.timestamp > input.referenceDate
    )
      return 'Não consegui identificar esse pedido com segurança.';
    const reply = inbound.replyToExternalMessageId
      ? null
      : this.dietaryAnswer(inbound.content);
    const open = reply
      ? await this.openQuestion(input, inbound.timestamp)
      : null;
    const statement = open ? null : restrictionStatement(inbound.content);
    if (open || statement) {
      if (
        this.config.get().mode !== PROFILE_ACQUISITION_MODE.PRODUCTIVE
          ? !(await this.eligibility.evaluate(input.userId)).eligible
          : !(await this.authorization?.isAllowed(input.userId))
      )
        return 'Não posso registrar essa informação no perfil pelo fluxo disponível agora.';
      return open
        ? this.resolveDietaryAnswer(input, open, reply!, inbound.timestamp)
        : restrictionQuestion(statement!);
    }
    const consent = this.consent(inbound.content);
    let declaration = this.declaration(inbound.content);
    if (
      this.config.get().mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE &&
      (consent !== null || declaration !== null) &&
      !(await this.authorization?.isAllowed(input.userId))
    )
      return 'Não posso registrar essa informação no perfil pelo fluxo disponível agora.';
    if (consent === null)
      return declaration
        ? declaration.casual
          ? FOOD_PREFERENCE_CONFIRMATION
          : PROFILE_CONFIRMATION
        : null;
    if (consent !== '') declaration = this.declaration(consent);
    else {
      if (inbound.replyToExternalMessageId) return CLARIFY;
      const previous = await this.prisma.message.findMany({
        where: {
          conversationId: input.conversationId,
          conversation: { userId: input.userId },
          direction: 'INBOUND',
          timestamp: { lt: inbound.timestamp },
        },
        select: {
          id: true,
          content: true,
          timestamp: true,
          conversation: { select: { id: true, userId: true } },
        },
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
        take: 2,
      });
      if (
        previous.some(
          (row) =>
            row.conversation.userId !== input.userId ||
            row.conversation.id !== input.conversationId ||
            row.timestamp >= inbound.timestamp ||
            row.id === input.messageId,
        )
      )
        return 'Não consegui identificar o referente com segurança.';
      const first = previous[0];
      if (
        !first ||
        inbound.timestamp.getTime() - first.timestamp.getTime() > 24 * 3600000
      )
        return CLARIFY;
      const restriction = restrictionStatement(first.content);
      if (restriction) return restrictionQuestion(restriction);
      declaration = this.declaration(first.content);
      const older = previous[1] ? this.declaration(previous[1].content) : null;
      if (
        older &&
        declaration &&
        (older.field !== declaration.field || older.value !== declaration.value)
      )
        return CLARIFY;
      const assistant = await this.references.recentAssistant({
        ...input,
        referenceDate: inbound.timestamp,
        afterDate: first.timestamp,
      });
      if (
        assistant !== null &&
        ![
          FOOD_PREFERENCE_CONFIRMATION,
          OLD_CONFIRMATION,
          PROFILE_CONFIRMATION,
        ].includes(assistant)
      )
        return CLARIFY;
    }
    if (!declaration) return CLARIFY;
    const mode = this.config.get().mode;
    const allowed =
      mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE
        ? !!(await this.authorization?.isAllowed(input.userId))
        : mode === PROFILE_ACQUISITION_MODE.INTERNAL &&
          (await this.eligibility.evaluate(input.userId)).eligible;
    if (!allowed)
      return 'Não posso registrar essa informação no perfil pelo fluxo disponível agora.';
    if (!declaration.casual) {
      const result = await this.rollout.requestProductiveClarification({
        userId: input.userId,
        sourceMessageId: input.messageId,
        referenceDate: inbound.timestamp,
        intent:
          declaration.field === Field.TRAINING_ENVIRONMENT ||
          declaration.field === Field.PHYSICAL_LIMITATIONS
            ? 'WORKOUT'
            : 'DIET',
        preselectedQuestion: {
          selectedProfileField: declaration.field,
          logicalTurn: 1,
        },
      });
      return result.questionCreated
        ? 'Essa informação será tratada pelo fluxo de confirmação específico do perfil.'
        : 'Essa informação precisa do fluxo de confirmação específico do perfil; não a registrei como preferência alimentar.';
    }
    const definition = this.registry.get(declaration.field);
    const answer = this.recognizer.recognize(
      {
        field: declaration.field,
        confirmationPolicy: definition.confirmationPolicy,
        reasonCode: 'MISSING_CONTEXTUAL_FIELD',
      },
      declaration.value,
    );
    if (answer.disposition !== 'RECOGNIZED') return CLARIFY;
    const command = this.factory.create({
      userId: input.userId,
      answer: { ...answer, confirmationRequired: false },
      source: CoachProfileValueSource.USER_CONFIRMED,
      referenceDate: inbound.timestamp.toISOString(),
      sourceOperationKey: `conversation-profile-consent:${input.userId}:${input.conversationId}:${input.messageId}`,
      reason: 'PROFILE_UPDATE',
    });
    if (!command) return CLARIFY;
    const result = await this.writer.execute(command);
    if (
      ['CREATED', 'UPDATED', 'UNCHANGED', 'DUPLICATE'].includes(result.status)
    )
      return declaration.field === Field.DECLARED_FOOD_REJECTIONS
        ? `Registrei no seu perfil que você não gosta de ${declaration.value}. Vou considerar isso nos próximos planos.`
        : `Registrei no seu perfil que você gosta de ${declaration.value}. Vou considerar isso nos próximos planos.`;
    if (result.status === 'CONFLICT')
      return 'Essa informação conflita com uma preferência já registrada. Qual delas está correta agora?';
    return 'Não consegui confirmar o registro dessa preferência; seu perfil não foi atualizado por este pedido.';
  }

  private fold(text: string): string {
    return new ConversationMessageNormalizerService().normalize(text).folded;
  }

  /** Only explicit permanent consent. A question about memory is not consent. */
  private consent(text: string): string | null {
    if (text.includes('?')) return null;
    const folded = this.fold(text);
    if (
      /^(?:quero que (?:voce )?lembre disso|quero que (?:voce )?lembre|pode guardar isso|salva isso no meu perfil|sim quero que (?:voce )?lembre|considere isso daqui pra frente|lembre disso)$/u.test(
        folded,
      )
    )
      return '';
    return (
      /^(?:e )?(?:quero que (?:voce )?lembre que|lembre que|salve no meu perfil que) (.+)$/u.exec(
        folded,
      )?.[1] ?? null
    );
  }

  private declaration(text: string): Declaration | null {
    if (text.includes('?')) return null;
    const taste = preferenceOnly(text);
    const folded = taste
      ? `nao gosto de ${this.fold(taste.food)}`
      : this.fold(text);
    if (
      /\b(?:hoje|amanha|temporariamente|talvez|acho|nao sei|essa semana|esta semana|agora|por enquanto)\b/u.test(
        folded,
      )
    )
      return null;
    const rejection =
      /^(?:eu )?nao (?:gosto de|curto) ([a-z][a-z0-9 -]{0,79})$/u.exec(folded);
    const preference =
      /^(?:eu )?gosto (?:muito )?de ([a-z][a-z0-9 -]{0,79})$/u.exec(folded);
    const candidate = rejection ?? preference;
    if (
      candidate &&
      !/\b(?:e|sou|tenho|gosto|amigo|esposa|irmao|alergia|alergico|alergica|intolerancia|medica|limitacao)\b/u.test(
        candidate[1],
      )
    )
      return Object.freeze({
        field: rejection
          ? Field.DECLARED_FOOD_REJECTIONS
          : Field.DECLARED_FOOD_PREFERENCES,
        value: candidate[1],
        casual: true,
      });
    if (
      /^(?:eu )?(?:tenho uma condicao medica|tenho (?:uma )?limitacao(?: fisica)?|tenho hipertensao)\b/u.test(
        folded,
      )
    )
      return {
        field: folded.includes('limitacao')
          ? Field.PHYSICAL_LIMITATIONS
          : Field.MEDICAL_CONDITIONS,
        value: folded,
        casual: false,
      };
    if (/^(?:eu )?treino em casa$/u.test(folded))
      return {
        field: Field.TRAINING_ENVIRONMENT,
        value: 'HOME',
        casual: false,
      };
    return null;
  }
}
