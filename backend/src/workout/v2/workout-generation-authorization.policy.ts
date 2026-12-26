import { requestFactClauses } from '../../context/profile-acquisition/request-fact-interpretation';
import {
  CONVERSATION_GOAL,
  type ConversationGoalDecision,
} from '../../context/conversation-goal-planner.contract';
import { explicitPlanningIntent } from '../../conversation/understanding/explicit-planning-intent';
import {
  affirmativePlanningText,
  hasWorkoutEffectRefusal,
} from '../../conversation/understanding/planning-request-polarity.policy';

export interface WorkoutEffectAuthorization {
  readonly effect: 'GENERATE' | 'UPDATE';
  readonly requestQuote: string;
  /**
   * D3 (approved 22/10): the effect and quote came from the contextual model
   * interpretation of this owned turn (durable semantic receipt). Only then the
   * closed-vocabulary intent classifier is not required again. Spans built by
   * code (stored original messages) keep the deterministic recognition.
   */
  readonly interpreted?: true;
}

/** A request on behalf of someone else is never the customer's own effect. */
export function isThirdPartyWorkoutRequest(text: string): boolean {
  const folded = text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
  return (
    (/\b(?:para|pra|pro)\s+(?:a\s+|o\s+)?(?:minha|meu|minhas|meus|sua|seu)\s+(?:esposa|mulher|marido|namorad[oa]|noiv[oa]|filh[oa]s?|irmaos?|irmas?|mae|pai|amig[oa]s?|cliente|clientes|alun[oa]s?|vizinh[oa]|colega|prim[oa]|ti[oa]|avo|sogr[oa])\b/u.test(
      folded,
    ) ||
      /\b(?:para|pra)\s+(?:ele|ela|eles|elas)\b/u.test(folded)) &&
    // "pra mim e pra minha esposa" still includes the customer's own plan.
    !/\b(?:pra|para)\s+(?:mim|nos)\b/u.test(folded)
  );
}

/** Subject/profile recognition is never permission to create or replace a plan. */
export function isWorkoutEffectAuthorized(
  text: string | undefined,
  semantic?: WorkoutEffectAuthorization,
): boolean {
  if (!text?.trim()) return false;
  const request = semantic ? semantic.requestQuote : text;
  if (!request.trim() || !text.includes(request)) return false;
  if (
    semantic &&
    (!affirmativePlanningText(request) ||
      !affirmativePlanningText(text).includes(affirmativePlanningText(request)))
  )
    return false;
  // An interpretation cannot turn a third person's wish into the customer's request.
  const clauses = requestFactClauses(text);
  if (
    clauses.length &&
    clauses.every((clause) => clause.subject === 'THIRD_PARTY')
  )
    return false;
  const fold = (value: string) =>
    value
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase();
  const parts = fold(text).split(/[,;.!?]|\b(?:mas|porem)\b/u);
  const refusesTraining = (part: string) =>
    /\bnao\s+(?:quero|vou|pretendo|gostaria de)\s+treinar\b/u.test(part);
  if (parts.some(refusesTraining)) {
    const requestedSeparately = parts.some((part) => {
      if (
        refusesTraining(part) ||
        (request !== text && !part.includes(fold(request)))
      )
        return false;
      return isWorkoutEffectAuthorized(part.trim());
    });
    if (!requestedSeparately) return false;
  }
  if (semantic?.interpreted === true)
    // A model may quote only the verb/object and omit the subject qualifier.
    // The complete owned turn must still pass the third-party veto.
    return !hasWorkoutEffectRefusal(text) && !isThirdPartyWorkoutRequest(text);
  // A quote proposes the request span; the established operation/domain policy
  // must independently recognize the requested effect. Modality is not consent.
  // B5/H4 (23/10): the lexical path carries the same third-party veto as
  // the interpreted one ("monta um treino pro meu filho" is not consent).
  if (isThirdPartyWorkoutRequest(text)) return false;
  const intent = explicitPlanningIntent(request);
  const currentIntent =
    text === request ? intent : explicitPlanningIntent(text);
  if (
    ![
      'WORKOUT_PLAN_REQUEST',
      'WORKOUT_PLAN_UPDATE_REQUEST',
      'COMBINED_PLAN_REQUEST',
    ].includes(currentIntent)
  )
    return false;
  return semantic?.effect === 'UPDATE'
    ? intent === 'WORKOUT_PLAN_UPDATE_REQUEST'
    : [
        'WORKOUT_PLAN_REQUEST',
        'WORKOUT_PLAN_UPDATE_REQUEST',
        'COMBINED_PLAN_REQUEST',
      ].includes(intent);
}

export function canGenerateWorkout(
  decision: ConversationGoalDecision | null | undefined,
  mutationReady = false,
): boolean {
  return (
    decision?.canExecute === true &&
    (decision.goal === CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN ||
      decision.goal === CONVERSATION_GOAL.GENERATE_COMBINED_PLANS ||
      (decision.goal === CONVERSATION_GOAL.UPDATE_WORKOUT_PLAN &&
        mutationReady))
  );
}
