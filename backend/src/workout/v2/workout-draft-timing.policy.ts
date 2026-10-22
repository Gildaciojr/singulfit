import type { WorkoutDraftActivityV14 } from './workout-v14.contract';

/** Known time only: count/distance doses have no fabricated cadence. */
export function workoutDraftActivitySeconds(
  activity: WorkoutDraftActivityV14,
): number {
  if (activity.kind !== 'RESISTANCE') return activity.seconds;
  const work =
    activity.dose.unit === 'SECONDS'
      ? activity.sets *
        activity.dose.maximum *
        (activity.dose.laterality === 'PER_SIDE' ? 2 : 1)
      : 0;
  return work + Math.max(0, activity.sets - 1) * activity.restSeconds;
}

export function workoutDraftKnownSeconds(
  activities: readonly WorkoutDraftActivityV14[],
): number {
  return activities.reduce(
    (seconds, activity) => seconds + workoutDraftActivitySeconds(activity),
    0,
  );
}
