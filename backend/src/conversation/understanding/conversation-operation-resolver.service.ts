import { Injectable } from '@nestjs/common';
import { isExplicitWorkoutPlanAdjustment } from '../../workout/v2/workout-plan-adjustment-request.policy';
import type { ConversationUnderstandingInput } from '../contracts/conversation-understanding.contract';
import { CONVERSATION_OPERATION } from '../contracts/conversation-intent.contract';
import type {
  ConversationOperationResolution,
  ConversationEntityRecognition,
  NormalizedConversationMessage,
} from '../contracts/conversation-understanding-pipeline.contract';
import type { ConversationOperation } from '../contracts/conversation-intent.contract';
import { isNutritionCurrentPlanRead } from '../../diet/nutrition-current-plan-read.policy';
import { isFullPlanReplacementRequest } from './full-plan-replacement.policy';
import { isNutritionAdvice } from './nutrition-request.policy';
import { affirmativePlanningText } from './planning-request-polarity.policy';
import { ConversationMessageNormalizerService } from './conversation-message-normalizer.service';
import { isWorkoutCurrentPlanRead } from '../../workout/v2/workout-current-plan-read.policy';
import { narratedThirdPersonAct, requestActFrame } from './request-act-frame';

@Injectable()
export class ConversationOperationResolverService {
  resolve(
    input: Pick<ConversationUnderstandingInput, 'continuity'>,
    message: NormalizedConversationMessage,
    recognized?: ConversationEntityRecognition,
  ): ConversationOperationResolution {
    message = {
      ...new ConversationMessageNormalizerService().normalize(
        affirmativePlanningText(message.original),
      ),
      question: message.question,
    };
    const text = message.folded;
    if (isNutritionAdvice(text)) {
      return Object.freeze({
        operation: CONVERSATION_OPERATION.PROVIDE_GUIDANCE,
        candidates: Object.freeze([CONVERSATION_OPERATION.PROVIDE_GUIDANCE]),
        explicit: true,
      });
    }
    const candidates: ConversationOperation[] = [];
    const fullReplacement = isFullPlanReplacementRequest(text);
    const explicitWorkoutRequest =
      /^(?:por favor\s+)?(?:eu\s+)?(?:quero|preciso(?: de)?|gostaria(?: de)?|monte|monta|crie|gere|refaca|refazer)\b/u.test(
        text,
      ) &&
      /\b(treino|treinar|ficha|correr|caminhar|caminhada|crossfit|musculacao|aerobico|cardio|prova de \d+ km)\b/u.test(
        text,
      ) &&
      (/\b(plano|treino|treinar|ficha|aerobico|cardio)\b/u.test(text) ||
        /\b(?:quero|preciso(?: de)?|gostaria(?: de)?)\s+(?:comecar a\s+|fazer\s+)?(?:correr|caminhar|caminhada|crossfit|musculacao)\b/u.test(
          text,
        ) ||
        /\bme preparar para uma prova de \d+ km\b/u.test(text)) &&
      !message.question;
    const explicitWorkoutAdjustment =
      !message.question && isExplicitWorkoutPlanAdjustment(text);
    const explicitUpdate =
      this.explicitPersistentMutation(message) || explicitWorkoutAdjustment;
    const add = (operation: ConversationOperation): void => {
      if (!candidates.includes(operation)) candidates.push(operation);
    };
    if (!fullReplacement && explicitWorkoutAdjustment)
      add(CONVERSATION_OPERATION.UPDATE_PLAN);
    if (
      !message.question &&
      /^(?:nao tenho|me de outra opcao|substitua essa refeicao)\b/u.test(
        text,
      ) &&
      (recognized?.entities.some(
        (entity) => entity.kind === 'FOOD' || entity.kind === 'MEAL',
      ) ||
        input.continuity.targetPlan === 'DIET')
    )
      add(CONVERSATION_OPERATION.SUBSTITUTE_ITEM);

    if (/\b(status|andamento|situacao)\b/u.test(text)) {
      add(CONVERSATION_OPERATION.PRESENT_PLAN_STATUS);
    }
    if (
      isNutritionCurrentPlanRead(message.folded) ||
      isWorkoutCurrentPlanRead(message.folded) ||
      /^(?:e\s+)?(?:hoje|amanha|segunda(?:-feira)?|terca(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|sabado|domingo)$/u.test(
        text,
      ) ||
      (!explicitUpdate &&
        /\b(plano atual|dieta atual|treino atual|mostr\w*|ver meu|qual e meu)\b/u.test(
          text,
        ))
    ) {
      add(CONVERSATION_OPERATION.PRESENT_CURRENT_PLAN);
    }
    if (!fullReplacement && /\b(tro(?:c|qu)\w*|substitu\w*)\b/u.test(text)) {
      const persistentMutation = explicitUpdate;
      add(
        persistentMutation &&
          /\b(alimento|comida|refeicao|exercicio|whey|frango|arroz|banana|creatina)\b/u.test(
            text,
          )
          ? CONVERSATION_OPERATION.SUBSTITUTE_ITEM
          : persistentMutation
            ? CONVERSATION_OPERATION.UPDATE_PLAN
            : CONVERSATION_OPERATION.PROVIDE_GUIDANCE,
      );
    }
    if (
      !fullReplacement &&
      /\b(atualiz\w*|ajust\w*|adapt\w*|alter\w*|mud\w*|melhor\w*|faz outro|faca outro|quero diferente)\b/u.test(
        text,
      )
    ) {
      if (!explicitWorkoutRequest || explicitUpdate)
        add(
          explicitUpdate
            ? CONVERSATION_OPERATION.UPDATE_PLAN
            : CONVERSATION_OPERATION.PROVIDE_GUIDANCE,
        );
    }
    if (/\b(revis\w*|progresso|evolucao|comparar|compare)\b/u.test(text)) {
      add(CONVERSATION_OPERATION.REVIEW_PROGRESS);
    }
    if (
      !fullReplacement &&
      /\b(mont\w*|cri\w*|elabor\w*|suger\w*|indi(?:c|qu)\w*)\b/u.test(text) &&
      /\b(refeicao|cafe da manha|almoco|jantar|lanche|ceia)\b/u.test(text) &&
      !/\b(plano|dieta|cardapio|alimentacao)\b/u.test(text)
    ) {
      add(CONVERSATION_OPERATION.PROVIDE_GUIDANCE);
    }
    if (
      !/\b(?:nao|nunca)\s+(?:quero|preciso)\b/u.test(text) &&
      // B3: "ela faz o treino de manhã" narrates; it asks for nothing.
      !narratedThirdPersonAct(message.original) &&
      (fullReplacement ||
        explicitWorkoutRequest ||
        /\b(gere|gerar|gera|crie|criar|cria|monte|montar|monta|elabore|elaborar|elabora|quero|preciso|faca|faz)\b/u.test(
          text,
        )) &&
      !candidates.includes(CONVERSATION_OPERATION.UPDATE_PLAN) &&
      !candidates.includes(CONVERSATION_OPERATION.SUBSTITUTE_ITEM) &&
      (explicitWorkoutRequest ||
        /\b(plano|dieta|treino|cardapio|alimentacao|ficha)\b/u.test(text))
    ) {
      add(CONVERSATION_OPERATION.GENERATE_PLAN);
    }
    // B3: when the phrase policies found no plan operation, read the turn's
    // act frame (verb morphology + determiner + polite modal + typo repair).
    const planOperations: ConversationOperation[] = [
      CONVERSATION_OPERATION.GENERATE_PLAN,
      CONVERSATION_OPERATION.UPDATE_PLAN,
      CONVERSATION_OPERATION.SUBSTITUTE_ITEM,
      CONVERSATION_OPERATION.PRESENT_CURRENT_PLAN,
      CONVERSATION_OPERATION.PRESENT_PLAN_STATUS,
      CONVERSATION_OPERATION.REVIEW_PROGRESS,
    ];
    if (!candidates.some((operation) => planOperations.includes(operation))) {
      const frame = requestActFrame(message.original);
      const planScoped =
        frame.object !== null ||
        /\b(treino|ficha|exercicio|supino|agachamento|leg press|academia|musculacao|corrida|dieta|cardapio|refeicao)\b/u.test(
          frame.repaired,
        ) ||
        recognized?.entities.some(
          (entity) =>
            entity.kind === 'EXERCISE' ||
            entity.kind === 'WORKOUT_ARTIFACT' ||
            entity.kind === 'NUTRITION_ARTIFACT' ||
            entity.kind === 'MEAL',
        ) === true;
      const framed =
        !planScoped || fullReplacement
          ? null
          : frame.act === 'CREATE'
            ? CONVERSATION_OPERATION.GENERATE_PLAN
            : frame.act === 'READ'
              ? CONVERSATION_OPERATION.PRESENT_CURRENT_PLAN
              : frame.act === 'UPDATE'
                ? CONVERSATION_OPERATION.UPDATE_PLAN
                : null;
      if (framed) candidates.unshift(framed);
    }
    if (
      candidates.length === 0 &&
      (message.question ||
        /\b(expli\w*|porque|por que|como funciona|orient\w*|duvida|o que)\b/u.test(
          text,
        ))
    ) {
      add(CONVERSATION_OPERATION.PROVIDE_GUIDANCE);
    }
    if (
      /^(sim|nao|claro|confirmo|pode|continue|continua|isso mesmo|cancela|cancelar|pare)\b/u.test(
        text,
      ) &&
      input.continuity.pendingConfirmation
    ) {
      add(CONVERSATION_OPERATION.REQUEST_CONFIRMATION);
    }
    if (candidates.length === 0 && message.hasLexicalContent) {
      add(CONVERSATION_OPERATION.ANSWER);
    }

    return Object.freeze({
      operation: candidates[0] ?? CONVERSATION_OPERATION.NONE,
      candidates: Object.freeze(candidates),
      explicit:
        candidates.length > 0 &&
        !(
          candidates.length === 1 &&
          candidates[0] === CONVERSATION_OPERATION.ANSWER
        ),
    });
  }

  private explicitPersistentMutation(
    message: NormalizedConversationMessage,
  ): boolean {
    if (message.question) return false;
    return (
      /^(?:(?:eu\s+)?quero\s+(?:que\s+voce\s+)?)?(?:tro(?:ca|que|car)|substitu(?:a|e|ir)|adapt(?:e|ar)|atualiz(?:e|ar)|ajust(?:e|ar)|altere|mude|melhore|fa(?:ca|z)\s+outro)\b/u.test(
        message.folded,
      ) ||
      /\b(?:no meu plano|na minha dieta|daqui para frente|permanentemente|definitivamente)\b/u.test(
        message.folded,
      )
    );
  }
}
