import { currentWorkoutModality } from '../../workout/v2/workout-modality-resolution.service';

/**
 * A request made only of its content: which training, and when. "CrossFit hoje
 * e amanhã em casa sem equipamento" has no "quero", yet asks for two sessions.
 *
 * Recognised only when EVERY word belongs to the vocabulary of a request
 * (modality, day, place, equipment, wish). Any other word (a report, a refusal,
 * another person, an opinion) leaves the message to the other readers.
 */
export type TrainingScheduleRequest = 'SESSIONS' | 'CHOICE';

const DAY =
  /\b(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/gu;
const VOCABULARY = new Set(
  [
    'hoje amanha segunda terca quarta quinta sexta sabado domingo feira',
    'crossfit academia musculacao corrida correr casa treino treinar',
    'sem equipamento equipamentos aparelhos so somente apenas com peso corpo',
    'quero queria gostaria preciso fazer treinos por favor pfv',
    'de da do na no em a o e ou um uma para pra',
  ]
    .join(' ')
    .split(' '),
);

const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function trainingScheduleRequest(
  text: string,
): TrainingScheduleRequest | null {
  const value = fold(text).trim();
  const words: string[] = value.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length || !words.every((word) => VOCABULARY.has(word)))
    return null;
  // "sem" only limits equipment; "sem academia hoje" is a refusal.
  if (/\bsem\b(?!\s+(?:equipamentos?|aparelhos?)\b)/u.test(value)) return null;
  const modality = (part: string) => currentWorkoutModality(part).modality;

  if (words.includes('ou')) {
    const options = value.split(/\bou\b/u).map(modality);
    return options.length === 2 &&
      options.every(Boolean) &&
      options[0] !== options[1]
      ? 'CHOICE'
      : null;
  }
  // A question about the schedule is not an order to create it.
  if (value.includes('?')) return null;
  const sessions: string[] = [];
  const schedule = value.replace(/\b(?:por favor|pfv)\b\s*[,.]?/gu, '');
  for (const part of schedule.split(/\s*(?:[,;.]|\be\b)\s*/u).filter(Boolean)) {
    // "em casa, so com o peso do corpo": no day of its own, same session.
    if (!sessions.length || part.match(DAY)) sessions.push(part);
    else sessions[sessions.length - 1] += ` e ${part}`;
  }
  if (sessions.length < 2) return null;
  const modalities = sessions.map((session) =>
    session.match(DAY)?.length === 1 ? modality(session) : null,
  );
  return modalities.every(Boolean) && new Set(modalities).size > 1
    ? 'SESSIONS'
    : null;
}
