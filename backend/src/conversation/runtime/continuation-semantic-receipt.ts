import type { Prisma } from '@prisma/client';
import type { WorkoutEffectAuthorization } from '../../workout/v2/workout-generation-authorization.policy';
import { record } from './conversation-continuation.contract';

export const CONTINUATION_SEMANTIC_RECEIPT = {
  eventType: 'CONTINUATION_SEMANTIC_RECEIPT',
  aggregateType: 'CONTINUATION_MESSAGE',
} as const;

/** Durable identity of one owned turn's semantic interpretation. */
export function continuationReceiptKey(
  userId: string,
  conversationId: string,
  messageId: string,
  type: string,
): string {
  return `${userId}:CONTINUATION_SEMANTICS:${conversationId}:${messageId}:${type}`;
}

/**
 * D3: the workout effect the model interpreted for an owned TEXT turn, read
 * from its completed durable receipt. Ownership is re-checked; a safety turn or
 * an incomplete/foreign receipt authorizes nothing.
 */
export async function interpretedWorkoutAuthorization(
  client: {
    readonly outboxEvent: Pick<Prisma.TransactionClient['outboxEvent'], 'findUnique'>;
  },
  input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly messageId: string;
  },
): Promise<WorkoutEffectAuthorization | null> {
  const receipt = await client.outboxEvent.findUnique({
    where: {
      eventType_aggregateType_aggregateId: {
        ...CONTINUATION_SEMANTIC_RECEIPT,
        aggregateId: continuationReceiptKey(
          input.userId,
          input.conversationId,
          input.messageId,
          'TEXT',
        ),
      },
    },
    select: { payload: true },
  });
  const payload = receipt?.payload;
  if (
    !record(payload) ||
    payload.state !== 'COMPLETED' ||
    payload.userId !== input.userId ||
    payload.conversationId !== input.conversationId ||
    payload.sourceMessageId !== input.messageId ||
    !record(payload.result) ||
    !record(payload.result.evidence) ||
    payload.result.evidence.safetyAction
  )
    return null;
  const effect = payload.result.evidence.workoutEffect;
  const quote = payload.result.evidence.workoutRequestQuote;
  return (effect === 'GENERATE' || effect === 'UPDATE') &&
    typeof quote === 'string' &&
    quote.trim()
    ? { effect, requestQuote: quote, interpreted: true }
    : null;
}
