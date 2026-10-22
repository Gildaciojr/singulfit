export interface WorkoutV15FallbackOrigin {
  readonly revision: 'V15_FALLBACK_V1';
  readonly userId: string;
  readonly operationKey: string;
  readonly requestId: string;
}

/** Explicit provenance for operations born under the current fallback policy.
 * Historical ledgers without this marker never acquire fallback permission. */
export function isWorkoutV15FallbackOrigin(
  value: unknown,
  identity: Readonly<{
    userId: string;
    operationKey: string;
    requestId?: string;
  }>,
): value is WorkoutV15FallbackOrigin {
  return (
    !!value &&
    typeof value === 'object' &&
    'revision' in value &&
    value.revision === 'V15_FALLBACK_V1' &&
    'userId' in value &&
    value.userId === identity.userId &&
    'operationKey' in value &&
    value.operationKey === identity.operationKey &&
    'requestId' in value &&
    typeof value.requestId === 'string' &&
    value.requestId.length > 0 &&
    value.requestId === identity.requestId
  );
}
import { durableTextOperation } from '../../ai/durable-text-operation.contract';

/** A crash between persisting the rejected V15 and starting V12 must not
 * turn a recoverable current operation into a permanently failed one. */
export function isRecoverableWorkoutV15Rejection(
  result: unknown,
  identity: Readonly<{
    userId: string;
    operationKey: string;
    requestId?: string;
  }>,
): boolean {
  const durable = durableTextOperation(result);
  if (
    !durable ||
    !result ||
    typeof result !== 'object' ||
    !('rejection' in result)
  )
    return false;
  const rejection = result.rejection;
  if (
    !rejection ||
    typeof rejection !== 'object' ||
    !('stage' in rejection) ||
    rejection.stage !== 'POST_GENERATION_VALIDATION' ||
    !('issues' in rejection) ||
    !Array.isArray(rejection.issues) ||
    !rejection.issues.some(
      (issue: unknown) =>
        !!issue &&
        typeof issue === 'object' &&
        'severity' in issue &&
        issue.severity === 'ERROR',
    )
  )
    return false;
  try {
    const frozen: unknown = JSON.parse(durable.executionContext);
    return (
      !!frozen &&
      typeof frozen === 'object' &&
      'fallbackOrigin' in frozen &&
      isWorkoutV15FallbackOrigin(frozen.fallbackOrigin, identity)
    );
  } catch {
    return false;
  }
}
