import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { realReplayCandidateOutput } from './workout-real-replay-p01.fixtures';
import type { GeneratedWorkoutPlanV2Candidate } from './workout-plan-v2.contract';

/** Simulated second provider response, NOT a production canonicalizer or observed AI output.
 * Programming decision: three rounds within a 12-minute total clock, not three 45s intervals.
 * Remove an unprescribed dangling reference, namespace repeated occurrences and their local refs.
 * The cooldown needs 120 + 2*60 = 240s; the original 180s clock cannot contain it.
 * Keep all actual activities, doses, equipment and the frozen one-session request.
 */
export function controlledWorkoutReplayRepair(): GeneratedWorkoutPlanV2Candidate {
  const candidate = new WorkoutPlanV2Parser().parse(realReplayCandidateOutput);
  return {
    ...candidate,
    sessions: candidate.sessions.map((session) => ({
      ...session,
      estimatedDurationMinutes: session.estimatedDurationMinutes + 1,
      blocks: session.blocks.map((block) => {
        const activities = block.activities.map((activity) => ({
          ...activity,
          activityKey:
            activity.activityKey === 'agachamento_curto'
              ? `${block.blockKey}_${activity.activityKey}`
              : activity.activityKey,
        }));
        return {
          ...block,
          estimatedDurationMinutes:
            block.blockKey === 'cooldown_home_1'
              ? 4
              : block.estimatedDurationMinutes,
          activities,
          work: block.work
            ? {
                ...block.work,
                ...(block.blockKey === 'cooldown_home_1'
                  ? { durationSeconds: 240 }
                  : {}),
                ...(block.blockKey === 'main_circuit_1'
                  ? { format: 'ROUNDS' as const, intervalSeconds: null }
                  : {}),
                movementActivityKeys: activities.map(
                  (activity) => activity.activityKey,
                ),
              }
            : block.work,
        };
      }),
    })),
  };
}
