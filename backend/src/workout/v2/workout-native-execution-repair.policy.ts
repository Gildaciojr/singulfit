import { isDeepStrictEqual } from 'node:util';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import type {
  GeneratedWorkoutPlanV2Candidate,
  WorkoutPlanValidationIssue,
} from './workout-plan-v2.contract';

export const NATIVE_EXECUTION_REPAIR = 'NATIVE_EXECUTION_V1' as const;

/** One narrowly scoped repair: preserve the authored native dose and remove
 * ONLY its contradictory redundant execution after the model proposes it.
 * No automatic alteration of timing, rounds, intensity or other activities. */
export function nativeExecutionRepairReference(
  candidate: GeneratedWorkoutPlanV2Candidate,
  issues: readonly WorkoutPlanValidationIssue[],
): GeneratedWorkoutPlanV2Candidate | null {
  const errors = issues.filter((issue) => issue.severity === 'ERROR');
  if (
    !errors.length ||
    errors.some(
      (issue) =>
        issue.code !== 'INVALID_PARAMETER' ||
        issue.category !== 'PRESCRIPTION' ||
        issue.reason !== 'EXECUTION_KIND_CONFLICT',
    )
  )
    return null;
  const paths = new Set(errors.map((issue) => issue.path));
  const matched = new Set<string>();
  const sessions = candidate.sessions.map((session) => ({
    ...session,
    blocks: session.blocks.map((block) => ({
      ...block,
      activities: block.activities.map((activity) => {
        const path = `${activity.activityKey}.prescription.execution`;
        if (
          !paths.has(path) ||
          (activity.kind !== 'TIMED' && activity.kind !== 'ENDURANCE') ||
          !activity.prescription?.execution
        )
          return activity;
        matched.add(path);
        return {
          ...activity,
          prescription: { ...activity.prescription, execution: null },
        };
      }),
    })),
  }));
  return matched.size === paths.size ? { ...candidate, sessions } : null;
}

/** Rebuild the same invariant after a durable asynchronous resume. Older
 * repair ledgers without this explicit marker retain their original policy. */
export function persistedNativeExecutionRepairReference(
  repairInput: string | null | undefined,
): GeneratedWorkoutPlanV2Candidate | null {
  if (!repairInput) return null;
  try {
    const input: unknown = JSON.parse(repairInput);
    if (!input || typeof input !== 'object' || !('repair' in input))
      return null;
    const repair = input.repair;
    if (
      !repair ||
      typeof repair !== 'object' ||
      !('contract' in repair) ||
      repair.contract !== NATIVE_EXECUTION_REPAIR ||
      !('originalCandidate' in repair) ||
      !('validationIssues' in repair) ||
      !Array.isArray(repair.validationIssues)
    )
      return null;
    const issues: WorkoutPlanValidationIssue[] = [];
    for (const value of repair.validationIssues) {
      if (!value || typeof value !== 'object' || !('severity' in value))
        return null;
      if (value.severity === 'WARNING') continue;
      if (
        value.severity !== 'ERROR' ||
        !('code' in value) ||
        value.code !== 'INVALID_PARAMETER' ||
        !('category' in value) ||
        value.category !== 'PRESCRIPTION' ||
        !('reason' in value) ||
        value.reason !== 'EXECUTION_KIND_CONFLICT' ||
        !('path' in value) ||
        typeof value.path !== 'string'
      )
        return null;
      issues.push({
        code: 'INVALID_PARAMETER',
        severity: 'ERROR',
        category: 'PRESCRIPTION',
        reason: 'EXECUTION_KIND_CONFLICT',
        path: value.path,
      });
    }
    return nativeExecutionRepairReference(
      new WorkoutPlanV2Parser().parse(JSON.stringify(repair.originalCandidate)),
      issues,
    );
  } catch {
    return null;
  }
}

export function matchesNativeExecutionRepair(
  reference: GeneratedWorkoutPlanV2Candidate,
  repaired: GeneratedWorkoutPlanV2Candidate,
): boolean {
  return isDeepStrictEqual(reference, repaired);
}
