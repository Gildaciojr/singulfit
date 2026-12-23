import { isThirdPartyWorkoutRequest } from '../../workout/v2/workout-generation-authorization.policy';
import { hasWorkoutEffectRefusal } from '../understanding/planning-request-polarity.policy';

export const WORKOUT_CHOICE_QUESTION =
  'Você quer ver o seu treino de hoje ou criar um treino novo?';

/** Said when an effect was interpreted but nothing was started. */
export function nothingStarted(text: string): string {
  if (isThirdPartyWorkoutRequest(text))
    return 'Só consigo montar treino para o titular desta conta, então não iniciei nada.';
  if (hasWorkoutEffectRefusal(text))
    return 'Tudo bem. Não montei nem alterei nenhum treino.';
  return 'Ainda não iniciei nenhum treino. Você quer que eu crie um treino novo?';
}
