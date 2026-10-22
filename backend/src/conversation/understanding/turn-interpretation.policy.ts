import { CoachProfileAcquisitionField } from '@prisma/client';
import {
  TURN_INTERPRETATION_VERSION,
  type InterpretedFact,
  type TurnInterpretation,
} from '../contracts/turn-interpretation.contract';
import {
  affirmativePlanningText,
  hasWorkoutEffectRefusal,
} from './planning-request-polarity.policy';

export type InterpretedWorkoutEffectDecision =
  | { readonly authorized: true; readonly effect: 'GENERATE' | 'UPDATE' }
  | {
      readonly authorized: false;
      readonly reason:
        | 'VERSION_UNSUPPORTED'
        | 'WRONG_MESSAGE'
        | 'NO_WORKOUT_EFFECT'
        | 'QUOTE_NOT_IN_MESSAGE'
        | 'NOT_AFFIRMED'
        | 'NOT_SELF'
        | 'REFUSED_IN_MESSAGE';
    };

/**
 * D3 (approved 22/10): a validated interpretation authorizes the workout
 * effect without a second closed-vocabulary classifier. Evidence, ownership,
 * polarity and subject are still mandatory; the deterministic refusal veto
 * ("não gere", "não quero treino") still applies to the whole turn.
 */
export function authorizeInterpretedWorkoutEffect(
  interpretation: TurnInterpretation,
  message: { readonly id: string; readonly content: string },
): InterpretedWorkoutEffectDecision {
  if (interpretation.version !== TURN_INTERPRETATION_VERSION)
    return { authorized: false, reason: 'VERSION_UNSUPPORTED' };
  const effect = interpretation.effect;
  if (
    interpretation.messageId !== message.id ||
    (effect && effect.evidence.messageId !== message.id)
  )
    return { authorized: false, reason: 'WRONG_MESSAGE' };
  if (
    !effect ||
    (effect.kind !== 'GENERATE_WORKOUT' && effect.kind !== 'UPDATE_WORKOUT')
  )
    return { authorized: false, reason: 'NO_WORKOUT_EFFECT' };
  const quote = effect.evidence.quote.trim();
  if (!quote || !message.content.includes(quote))
    return { authorized: false, reason: 'QUOTE_NOT_IN_MESSAGE' };
  if (effect.polarity !== 'AFFIRMED')
    return { authorized: false, reason: 'NOT_AFFIRMED' };
  if (effect.subject !== 'SELF')
    return { authorized: false, reason: 'NOT_SELF' };
  const affirmedQuote = affirmativePlanningText(quote);
  if (
    hasWorkoutEffectRefusal(message.content) ||
    !affirmedQuote ||
    !affirmativePlanningText(message.content).includes(affirmedQuote)
  )
    return { authorized: false, reason: 'REFUSED_IN_MESSAGE' };
  return {
    authorized: true,
    effect: effect.kind === 'UPDATE_WORKOUT' ? 'UPDATE' : 'GENERATE',
  };
}

const SENSITIVE_FIELDS: readonly CoachProfileAcquisitionField[] = [
  CoachProfileAcquisitionField.ALLERGIES,
  CoachProfileAcquisitionField.FOOD_INTOLERANCES,
  CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
  CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
];

export type InterpretedFactDisposition =
  | 'WRITE'
  | 'ASK_CONFIRMATION'
  | 'IGNORE';

/**
 * Uncertain, third-party, quoted or hypothetical statements never become
 * the customer's fact. A named health item keeps the existing confirmation
 * decision; a clear self negative ("não tenho alergia") advances.
 */
export function interpretedFactDisposition(
  fact: InterpretedFact,
  message: { readonly id: string; readonly content: string },
): InterpretedFactDisposition {
  if (
    fact.evidence.messageId !== message.id ||
    !fact.evidence.quote.trim() ||
    !message.content.includes(fact.evidence.quote.trim()) ||
    fact.subject !== 'SELF'
  )
    return 'IGNORE';
  if (fact.polarity === 'UNCERTAIN') return 'ASK_CONFIRMATION';
  if (SENSITIVE_FIELDS.includes(fact.field)) {
    const clearNegative =
      fact.polarity === 'NEGATED' &&
      (fact.value === null ||
        (Array.isArray(fact.value) && fact.value.length === 0));
    return clearNegative ? 'WRITE' : 'ASK_CONFIRMATION';
  }
  return 'WRITE';
}
