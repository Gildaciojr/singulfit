import { workoutEquipmentBaseline } from './workout-equipment-defaults';
import { declaredWorkoutEquipment } from './declared-workout-equipment';
import type { WorkoutEquipment } from './workout-planning-context.contract';
import type { WorkoutWeekday } from '@prisma/client';
import { currentWorkoutModality } from './workout-modality-resolution.service';

export const datedModalityLabels = {
  GYM_STRENGTH: 'Academia',
  RUNNING: 'Corrida',
  CROSSFIT: 'CrossFit',
  HOME_WORKOUT: 'Treino em casa',
} as const;

function supported(
  modality: string | null,
): modality is keyof typeof datedModalityLabels {
  return modality !== null && Object.hasOwn(datedModalityLabels, modality);
}

export interface DatedWorkoutSession {
  equipment?: readonly WorkoutEquipment[];
  weekday: WorkoutWeekday;
  date: string;
  modality: keyof typeof datedModalityLabels;
}

const weekdays: WorkoutWeekday[] = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
];
const names = [
  'domingo',
  'segunda',
  'terca',
  'quarta',
  'quinta',
  'sexta',
  'sabado',
];

export function datedWorkoutSessions(
  text: string,
  at: Date,
  timezone: string,
): DatedWorkoutSession[] | undefined {
  const normalized = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (/\b(?:ou|nao|talvez|ontem|passado)\b/u.test(normalized)) return;
  // A conjunction can join equipment as well as sessions. Split only
  // between two dated clauses, keeping the equipment list with its owner.
  const segments = normalized.split(/\s*(?:[,;]|\be\b)\s*/u).filter(Boolean);
  const clauses: string[] = [];
  const dayPattern =
    /\b(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/gu;
  for (const segment of segments) {
    if (!clauses.length || segment.match(dayPattern)) clauses.push(segment);
    else clauses[clauses.length - 1] += ' e ' + segment;
  }
  if (clauses.length !== 2) return;
  const local = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
  const base = new Date(local + 'T00:00:00Z');
  const sessions: DatedWorkoutSession[] = [];
  for (const clause of clauses) {
    const days = clause.match(dayPattern);
    const { modality } = currentWorkoutModality(clause);
    if (days?.length !== 1 || !supported(modality)) return;
    const day = days[0];
    const offset =
      day === 'hoje'
        ? 0
        : day === 'amanha'
          ? 1
          : (names.indexOf(day) - base.getUTCDay() + 7) % 7;
    const date = new Date(base.getTime() + offset * 86400000);
    const equipment = declaredWorkoutEquipment(clause);
    sessions.push({
      ...(equipment && {
        equipment: [
          ...new Set([
            'BODYWEIGHT' as const,
            ...(equipment.status === 'CONFIRMED' ? equipment.value : []),
          ]),
        ],
      }),
      weekday: weekdays[date.getUTCDay()],
      date: date.toISOString().slice(0, 10),
      modality,
    });
  }
  if (sessions[0].modality === sessions[1].modality) return;
  if (sessions.some((slot) => slot.equipment)) {
    for (const slot of sessions) {
      const environment = slot.modality === 'CROSSFIT' ? 'CROSSFIT_BOX' : slot.modality === 'GYM_STRENGTH' ? 'FULL_GYM' : 'HOME';
      const baseline = workoutEquipmentBaseline(environment);
      slot.equipment ??= baseline && baseline.status !== 'NOT_SET' ? baseline.value : ['BODYWEIGHT'];
    }
  }
  return sessions.sort((a, b) => a.date.localeCompare(b.date));
}

/** Only an explicit pair of different modalities may share one calendar day. */
export function explicitlySharedDay(
  slots: readonly DatedWorkoutSession[] | undefined,
  days: readonly (string | null | undefined)[],
): boolean {
  return (
    slots?.length === 2 &&
    days.length === 2 &&
    slots[0].date === slots[1].date &&
    slots[0].modality !== slots[1].modality &&
    days.every((day) => day === slots[0].weekday && day === slots[1].weekday)
  );
}
