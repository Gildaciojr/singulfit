import {
  CONFIRMABLE_PROFILE_MODALITIES,
  type ConfirmableProfileModality,
  type ProfileAcquisitionConversationContext,
} from '../context/coach-adaptive-profile-collector.contract';

export interface RunningPlanningGateInput {
  /** Modality declared in the current request (or chosen in a later explicit answer). */
  readonly declaredModality: string | null;
  /** Saved TRAINING_MODALITY, if any. */
  readonly profileModality: string | null;
  /** The user already answered the modality question of THIS request. */
  readonly profileModalityExplicit: boolean;
  /** Current continuous running capacity in km; null when unknown. */
  readonly runningCapacityKm: number | null;
}

export type RunningPlanningGate = Pick<
  ProfileAcquisitionConversationContext,
  | 'runningModalityPrompt'
  | 'requiresRunningCapacityProfile'
  | 'profileModalityToConfirm'
>;

/**
 * Order before any generation:
 * 1. a request that names no modality never assumes the saved one: it is
 *    confirmed once per request, for every modality (owner rule, 22/10);
 * 2. running needs a known capacity;
 * 3. capacity 0 never generates running: walking is offered instead.
 */
export function runningPlanningGate(
  input: RunningPlanningGateInput,
): RunningPlanningGate {
  if (
    input.declaredModality === null &&
    input.profileModality !== null &&
    !input.profileModalityExplicit
  ) {
    if (input.profileModality === 'RUNNING')
      return Object.freeze({ runningModalityPrompt: 'CONFIRM_PROFILE_RUNNING' });
    if (isConfirmable(input.profileModality))
      return Object.freeze({
        runningModalityPrompt: 'CONFIRM_PROFILE_MODALITY',
        profileModalityToConfirm: input.profileModality,
      });
  }
  const modality = input.declaredModality ?? input.profileModality;
  if (modality !== 'RUNNING') return Object.freeze({});
  if (input.runningCapacityKm === null)
    return Object.freeze({ requiresRunningCapacityProfile: true });
  if (input.runningCapacityKm <= 0)
    return Object.freeze({ runningModalityPrompt: 'OFFER_WALKING' });
  return Object.freeze({});
}

function isConfirmable(value: string): value is ConfirmableProfileModality {
  return (CONFIRMABLE_PROFILE_MODALITIES as readonly string[]).includes(value);
}
