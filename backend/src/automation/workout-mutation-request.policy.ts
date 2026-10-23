import { isProductivePlanCreationRequest } from '../conversation/understanding/full-plan-replacement.policy';
import { isExplicitWorkoutPlanAdjustment } from '../workout/v2/workout-plan-adjustment-request.policy';
import type { CoachCommandIntent } from './coach-command.service';
import { hasWorkoutEffectRefusal } from '../conversation/understanding/planning-request-polarity.policy';

/** Whether a WORKOUT message asks to change the existing plan (not to create one). */
export function isWorkoutMutationRequest(
  intent: CoachCommandIntent,
  message: string | undefined,
): boolean {
  if (intent !== 'WORKOUT' || !message) return false;
  // B3: "não quero treino agora" refuses an effect; it never changes the plan.
  if (hasWorkoutEffectRefusal(message)) return false;
  const normalized = message
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
  if (/\bnovo plano\b/u.test(normalized)) return false;
  // "agora" alone is timing ("monta um treino agora"); it marks a change only
  // with a declared new circumstance and never for a plan creation request.
  const changedNow =
    /\bagora\b/u.test(normalized) &&
    !isProductivePlanCreationRequest(message) &&
    /\b(?:quero|vou|estou|tenho|posso|consigo|preciso|nao)\b/u.test(normalized);
  return (
    isExplicitWorkoutPlanAdjustment(message) ||
    changedNow ||
    /\b(troque|trocar|substitua|substituir|nao posso fazer|nao tenho|sem essa maquina|adapte|adapta|adaptar|ajuste|ajusta|inclua|incluir|so tenho|so vou treinar|vou treinar so|focar mais|vou comecar a correr|quero comecar a correr)\b/u.test(
      normalized,
    )
  );
}
