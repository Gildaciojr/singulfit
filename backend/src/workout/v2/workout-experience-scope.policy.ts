import type { CoachProfileSnapshot } from '../../context/coach-profile-snapshot.contract';
import {
  WORKOUT_MODALITY,
  type WorkoutModality,
} from './workout-planning-artifact.contract';
import type { WorkoutRecognizedContext } from './workout-planning-context.contract';

/** A saved level in one discipline is not evidence of technical readiness in
 * another. A current, explicit level for the requested modality can resolve it. */
export function workoutExperienceNeedsModalityConfirmation(
  snapshot: CoachProfileSnapshot,
  recognized: WorkoutRecognizedContext,
  target: WorkoutModality,
): boolean {
  if (recognized.experienceScopePolicy !== 'MODALITY_V1') return false;
  const level = recognized.experience;
  const source = recognized.factSources?.experience;
  const inherited =
    recognized.mutation?.inheritedProfileFields?.includes('experience');
  if (
    level?.status === 'CONFIRMED' &&
    !inherited &&
    (source === undefined || source === 'CURRENT_EXPLICIT')
  )
    return false;
  const saved = snapshot.training.preferredModality;
  return (
    saved.status === 'KNOWN' &&
    Object.values(WORKOUT_MODALITY).some(
      (modality) => modality === saved.value,
    ) &&
    saved.value !== target &&
    snapshot.training.experienceLevel.status === 'KNOWN'
  );
}
