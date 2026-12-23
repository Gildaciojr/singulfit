import { isThirdPartyWorkoutRequest } from '../../workout/v2/workout-generation-authorization.policy';
import { legacyWorkoutModality } from '../../workout/v2/workout-modality-resolution.service';
import type { WorkoutModality } from '../../workout/v2/workout-planning-artifact.contract';
import { hasWorkoutEffectRefusal } from '../understanding/planning-request-polarity.policy';

export type DatedModality = Readonly<{
  modality: WorkoutModality;
  label: string;
  day: string;
}>;

const LABEL: Partial<Record<WorkoutModality, string>> = {
  GYM_STRENGTH: 'musculação',
  RUNNING: 'corrida',
  WALKING: 'caminhada',
  CYCLING: 'bike',
  CROSSFIT: 'CrossFit',
  CALISTHENICS: 'calistenia',
  FUNCTIONAL: 'funcional',
  HOME_WORKOUT: 'treino em casa',
  MOBILITY: 'mobilidade',
  CARDIO_CONDITIONING: 'cardio',
};

/**
 * Two different modalities, each tied to its own day, in one request. The
 * planner takes one at a time, so both are kept and the customer picks.
 */
export function datedModalities(text: string): readonly DatedModality[] | null {
  if (text.includes('?') || hasWorkoutEffectRefusal(text)) return null;
  if (isThirdPartyWorkoutRequest(text)) return null;
  const found: DatedModality[] = [];
  for (const clause of text.split(/[,;.]|\s+e\s+/iu)) {
    const day =
      /\b(hoje|amanh[ãa]|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(?:-feira)?\b/iu.exec(
        clause,
      )?.[0];
    const modality = legacyWorkoutModality(clause).modality;
    if (!day || !modality || !LABEL[modality]) continue;
    if (/\b(?:treinei|fiz|corri|fui|ontem)\b/iu.test(clause)) return null;
    if (!found.some((item) => item.modality === modality))
      found.push({ modality, label: LABEL[modality]!, day: day.toLowerCase() });
  }
  return found.length > 1 ? found : null;
}

export function whichModalityFirst(items: readonly DatedModality[]): string {
  const listed = items.map((item) => `${item.label} (${item.day})`);
  return `Anotei ${listed.slice(0, -1).join(', ')} e ${listed.at(-1)}. Monto um treino por vez: por qual começo? Ainda não iniciei nenhum.`;
}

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
