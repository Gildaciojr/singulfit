import { AIJobStatus, AIJobType, type OutboxEvent } from '@prisma/client';
import {
  DURABLE_TEXT_REVISION,
  DurableTextPendingError,
} from '../../ai/durable-text-operation.contract';
import { WorkoutAsyncCompletionService } from '../../automation/workout-async-completion.service';
import { EventHandlerRegistry } from '../../event-bus/event-handler.registry';
import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { isRecoverableWorkoutV15Rejection } from './workout-fallback-origin.policy';

const identity = {
  userId: 'synthetic-user',
  operationKey: 'synthetic-operation',
  requestId: 'synthetic-request',
};
function failedResult(current = true) {
  return {
    rejection: {
      stage: 'POST_GENERATION_VALIDATION',
      issues: [
        {
          code: 'INVALID_PARAMETER',
          severity: 'ERROR',
          path: 'session_1.cooldown',
        },
      ],
    },
    durableTextOperation: {
      revision: DURABLE_TEXT_REVISION,
      requestInput: '{}',
      deadlineAt: '2026-10-23T00:00:00Z',
      attempts: [],
      initialValidated: true,
      repairInput: null,
      accountingIssue: null,
      executionContext: JSON.stringify({
        ...(current
          ? { fallbackOrigin: { revision: 'V15_FALLBACK_V1', ...identity } }
          : {}),
        applicationInput: {
          ownership: {
            userId: identity.userId,
            profileId: 'synthetic-profile',
          },
          generationInput: {
            userId: identity.userId,
            referenceDate: '2026-10-22T00:00:00Z',
            currentRequest: { requestId: identity.requestId },
            snapshot: {},
            recognizedContext: {},
            decision: {},
          },
        },
      }),
    },
  };
}

describe('A1 persisted rejection recovery boundary', () => {
  it('requires both current provenance and structured validation failure', () => {
    expect(isRecoverableWorkoutV15Rejection(failedResult(), identity)).toBe(
      true,
    );
    expect(
      isRecoverableWorkoutV15Rejection(failedResult(false), identity),
    ).toBe(false);
    expect(
      isRecoverableWorkoutV15Rejection(failedResult(), {
        ...identity,
        requestId: 'another-request',
      }),
    ).toBe(false);
    expect(
      isRecoverableWorkoutV15Rejection(
        { ...failedResult(), rejection: { stage: 'GENERATION', issues: [] } },
        identity,
      ),
    ).toBe(false);
    expect(
      isRecoverableWorkoutV15Rejection(
        {
          ...failedResult(),
          rejection: {
            stage: 'POST_GENERATION_VALIDATION',
            issues: [{ severity: 'WARNING' }],
          },
        },
        identity,
      ),
    ).toBe(false);
    const malformed = failedResult();
    malformed.durableTextOperation.executionContext = '{';
    expect(isRecoverableWorkoutV15Rejection(malformed, identity)).toBe(false);
  });

  it.each([true, false])(
    'completion only resumes current rejected work (%s)',
    async (current) => {
      const execute = jest
        .fn()
        .mockRejectedValue(new DurableTextPendingError());
      const deliverWorkoutCompletion = jest.fn().mockResolvedValue(undefined);
      const completion = new WorkoutAsyncCompletionService(
        {
          aIJob: {
            findUniqueOrThrow: jest
              .fn()
              .mockResolvedValue({
                id: 'synthetic-job',
                ...identity,
                type: AIJobType.WORKOUT,
                status: AIJobStatus.FAILED,
                result: failedResult(current),
              }),
          },
          message: {
            findFirst: jest.fn().mockResolvedValue({ id: identity.requestId }),
          },
        } as never,
        { execute } as never,
        new WorkoutPlanV2Formatter(),
        { deliverWorkoutCompletion } as never,
        new EventHandlerRegistry(),
      );
      const event = { aggregateId: 'synthetic-job' } as OutboxEvent;
      if (current) {
        await expect(completion.complete(event)).rejects.toBeInstanceOf(
          DurableTextPendingError,
        );
        expect(execute).toHaveBeenCalledTimes(1);
        expect(deliverWorkoutCompletion).not.toHaveBeenCalled();
      } else {
        await completion.complete(event);
        expect(execute).not.toHaveBeenCalled();
        expect(deliverWorkoutCompletion).toHaveBeenCalledWith(
          expect.objectContaining({
            messageId: identity.requestId,
            content: expect.stringContaining('Não consegui concluir'),
          }),
        );
      }
    },
  );
});
