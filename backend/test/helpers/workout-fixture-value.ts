import type { WorkoutPlanningValue } from '../../src/workout/v2/workout-planning-context.contract';

/** Read a resolved fixture datum without pretending a NOT_SET value is present. */
export function workoutFixtureValue<T>(
  datum: WorkoutPlanningValue<T> | undefined,
): T | undefined {
  return datum && datum.status !== 'NOT_SET' ? datum.value : undefined;
}
