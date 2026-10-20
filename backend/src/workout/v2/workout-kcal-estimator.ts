import type {
  WorkoutActivityV2,
  WorkoutSessionV2,
} from './workout-plan-v2.contract';
import {
  estimateWorkoutActivity,
  estimateWorkoutSession,
} from './workout-duration-estimator';

export const WORKOUT_KCAL_ESTIMATE_VERSION = 'workout-kcal:v1';

export interface WorkoutKcalEstimate {
  readonly minutesMin: number;
  readonly minutesMax: number;
  readonly kcalMin: number;
  readonly kcalMax: number;
  readonly bodyWeightKg: number;
  readonly confidence: 'HIGH' | 'LOW';
  readonly version: typeof WORKOUT_KCAL_ESTIMATE_VERSION;
}

/** Compendium of Physical Activities METs. Resistance values already average the rests. */
const METS = {
  STRENGTH: { LIGHT: 3.0, MODERATE: 3.5, HIGH: 6.0 },
  TIMED: { LIGHT: 4.0, MODERATE: 6.0, HIGH: 8.0 },
  WALK: { CONVERSATIONAL: 3.0, LIGHT: 3.0, MODERATE: 3.8, HIGH: 5.0 },
  RUN: { CONVERSATIONAL: 7.0, LIGHT: 7.0, MODERATE: 8.3, HIGH: 10.0 },
  CYCLE: { CONVERSATIONAL: 4.0, LIGHT: 4.0, MODERATE: 6.8, HIGH: 8.0 },
  MOBILITY: 2.3,
} as const;

/** Running METs by speed (km/h), used when distance and duration are both explicit. */
const RUN_SPEED_METS: readonly (readonly [number, number])[] = [
  [6.4, 6.0],
  [8.0, 8.3],
  [9.7, 9.8],
  [11.3, 11.0],
  [12.9, 11.8],
  [14.5, 12.8],
  [16.1, 14.5],
];

export function workoutActivityMet(activity: WorkoutActivityV2): number {
  switch (activity.kind) {
    case 'STRENGTH':
      return METS.STRENGTH[activity.intensity];
    case 'TIMED':
      return METS.TIMED[activity.intensity];
    case 'MOBILITY':
      return METS.MOBILITY;
    case 'ENDURANCE': {
      if (
        activity.mode === 'RUN' &&
        activity.distanceKm !== null &&
        activity.distanceKm > 0 &&
        activity.durationMinutes > 0
      ) {
        const speed = activity.distanceKm / (activity.durationMinutes / 60);
        let met: number = RUN_SPEED_METS[0][1];
        for (const [minimumSpeed, value] of RUN_SPEED_METS)
          if (speed >= minimumSpeed) met = value;
        return met;
      }
      return METS[activity.mode][activity.intensity];
    }
  }
}

/** Net (above-rest) kcal: (MET - 1) x kg x minutes / 60. */
function netKcal(met: number, bodyWeightKg: number, minutes: number): number {
  return (Math.max(0, met - 1) * bodyWeightKg * minutes) / 60;
}

const roundTo5 = (value: number) => Math.round(value / 5) * 5;

/**
 * Planned-session energy estimate, informative only: never added to diet targets.
 * Returns null without a plausible body weight or any measurable activity.
 */
export function estimateWorkoutSessionKcal(
  session: WorkoutSessionV2,
  bodyWeightKg: number | null,
): WorkoutKcalEstimate | null {
  if (
    bodyWeightKg === null ||
    !Number.isFinite(bodyWeightKg) ||
    bodyWeightKg < 25 ||
    bodyWeightKg > 350
  )
    return null;
  let kcalMin = 0;
  let kcalMax = 0;
  for (const block of session.blocks) {
    if (block.work) {
      // A clocked block (AMRAP/EMOM/...) runs at the pace of its hardest movement.
      const met = Math.max(
        METS.MOBILITY,
        ...block.activities.map(workoutActivityMet),
      );
      const minutes = block.work.durationSeconds / 60;
      kcalMin += netKcal(met, bodyWeightKg, minutes);
      kcalMax += netKcal(met, bodyWeightKg, minutes);
      continue;
    }
    for (const activity of block.activities) {
      const minutes = estimateWorkoutActivity(activity);
      const met = workoutActivityMet(activity);
      kcalMin += netKcal(met, bodyWeightKg, minutes.minimumMinutes);
      kcalMax += netKcal(met, bodyWeightKg, minutes.maximumMinutes);
    }
  }
  const duration = estimateWorkoutSession(session);
  if (
    !Number.isFinite(kcalMin) ||
    !Number.isFinite(kcalMax) ||
    kcalMax <= 0 ||
    !Number.isFinite(duration.maximumMinutes)
  )
    return null;
  return Object.freeze({
    minutesMin: Math.round(duration.minimumMinutes),
    minutesMax: Math.round(duration.maximumMinutes),
    kcalMin: roundTo5(kcalMin),
    kcalMax: Math.max(roundTo5(kcalMin), roundTo5(kcalMax)),
    bodyWeightKg: Math.round(bodyWeightKg * 100) / 100,
    confidence: duration.confidence,
    version: WORKOUT_KCAL_ESTIMATE_VERSION,
  });
}
