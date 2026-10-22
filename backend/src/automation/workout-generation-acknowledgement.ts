import type { Prisma } from '@prisma/client';
import { scheduleDirectNotice } from '../event-bus/direct-notice';

export const WORKOUT_GENERATION_ACK_SOURCE = 'WORKOUT_GENERATION_ACK';
export const WORKOUT_GENERATION_ACK_TEXT = {
  GENERATE:
    'Recebi! Já estou montando seu treino. Pode levar cerca de 1 minuto, e eu te mando aqui assim que ficar pronto.',
  UPDATE:
    'Recebi! Já estou ajustando seu treino. Pode levar cerca de 1 minuto, e eu te mando aqui assim que ficar pronto.',
} as const;

/**
 * B2 (22/10): the customer hears back right away, before a generation that
 * can take a minute or more. Scheduled before the provider call, never in the
 * same idempotency identity as the final answer, and only once per request
 * even across retries of the same turn.
 */
export async function scheduleWorkoutGenerationAck(
  prisma: {
    $transaction<T>(
      operation: (transaction: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T>;
  },
  input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly messageId: string;
    readonly effect: 'GENERATE' | 'UPDATE';
    readonly at: Date;
  },
): Promise<boolean> {
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`
      WITH advisory_lock AS (
        SELECT pg_advisory_xact_lock(hashtext(${`workout-generation-ack:${input.messageId}`}))
      )
      SELECT true AS "locked" FROM advisory_lock
    `;
    const source = await transaction.message.findFirst({
      where: {
        id: input.messageId,
        conversationId: input.conversationId,
        direction: 'INBOUND',
        conversation: { userId: input.userId, status: 'ACTIVE' },
      },
      select: { id: true },
    });
    if (!source) return false;
    return scheduleDirectNotice(transaction, {
      userId: input.userId,
      conversationId: input.conversationId,
      content: WORKOUT_GENERATION_ACK_TEXT[input.effect],
      source: WORKOUT_GENERATION_ACK_SOURCE,
      dedupeKey: 'acknowledgedMessageId',
      dedupeValue: input.messageId,
      context: { sourceMessageId: input.messageId },
      at: input.at,
    });
  });
}
