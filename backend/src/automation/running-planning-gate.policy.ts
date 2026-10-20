import type { ProfileAcquisitionConversationContext } from '../context/coach-adaptive-profile-collector.contract';

export interface RunningPlanningGateInput {
  /** Modality declared in the current request (or chosen in a later explicit answer). */
  readonly declaredModality: string | null;
  /** Saved TRAINING_MODALITY, if any. */
  readonly profileModality: string | null;
  /** The saved modality came from the user's own explicit answer. */
  readonly profileModalityExplicit: boolean;
  /** Current continuous running capacity in km; null when unknown. */
  readonly runningCapacityKm: number | null;
}

export type RunningPlanningGate = Pick<
  ProfileAcquisitionConversationContext,
  'runningModalityPrompt' | 'requiresRunningCapacityProfile'
>;

/**
 * Order before any RUNNING generation:
 * 1. a RUNNING that only exists in the profile and was never explicitly chosen
 *    is confirmed first;
 * 2. running needs a known capacity;
 * 3. capacity 0 never generates running: walking is offered instead.
 */
export function runningPlanningGate(
  input: RunningPlanningGateInput,
): RunningPlanningGate {
  if (
    input.declaredModality === null &&
    input.profileModality === 'RUNNING' &&
    !input.profileModalityExplicit
  )
    return Object.freeze({ runningModalityPrompt: 'CONFIRM_PROFILE_RUNNING' });
  const modality = input.declaredModality ?? input.profileModality;
  if (modality !== 'RUNNING') return Object.freeze({});
  if (input.runningCapacityKm === null)
    return Object.freeze({ requiresRunningCapacityProfile: true });
  if (input.runningCapacityKm <= 0)
    return Object.freeze({ runningModalityPrompt: 'OFFER_WALKING' });
  return Object.freeze({});
}
