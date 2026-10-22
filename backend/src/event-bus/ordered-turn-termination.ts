import type { OutboxEvent, Prisma } from '@prisma/client';
import { INTERNAL_EVENT } from './event-bus.constants';

export const ORDERED_TURN_TERMINATED_SOURCE = 'ORDERED_TURN_TERMINATED';
export const ORDERED_TURN_TERMINATED_NOTICE =
  'Não consegui processar sua mensagem anterior. Pode me mandar de novo?';

export interface OrderedTurnTermination {
  readonly turnClosed: boolean;
  readonly noticeScheduled: boolean;
}

/**
 * A dead-lettered customer turn is closed in the same transaction, so later
 * turns of the same user are never blocked by it, and the customer receives
 * one terminal notice through the regular scheduled-message delivery.
 * Returns null for events that do not represent a customer turn.
 */
export async function terminateOrderedTurn(
  transaction: Prisma.TransactionClient,
  event: Pick<OutboxEvent, 'id' | 'eventType' | 'aggregateId'>,
  at: Date,
): Promise<OrderedTurnTermination | null> {
  if (event.eventType === INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED) {
    const closed = await transaction.$executeRaw`
      UPDATE "evolution_inbound_events" inbox
      SET "turnProcessedAt" = (${at}::timestamptz AT TIME ZONE 'UTC')
      FROM "messages" message, "conversations" conversation
      WHERE message."id" = ${event.aggregateId}
        AND conversation."id" = message."conversationId"
        AND conversation."userId" = inbox."orderingUserId"
        AND inbox."instanceName" = message."instanceName"
        AND inbox."externalMessageId" = message."externalMessageId"
        AND inbox."admissionSequence" IS NOT NULL AND inbox."turnProcessedAt" IS NULL
    `;
    const message = await transaction.message.findFirst({
      where: { id: event.aggregateId, direction: 'INBOUND' },
      select: {
        conversationId: true,
        conversation: { select: { userId: true, status: true } },
      },
    });
    const noticeScheduled =
      message?.conversation.status === 'ACTIVE'
        ? await scheduleTerminalNotice(
            transaction,
            message.conversation.userId,
            message.conversationId,
            event.id,
            at,
          )
        : false;
    return { turnClosed: closed > 0, noticeScheduled };
  }
  if (event.eventType === INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED) {
    const closed = await transaction.$executeRaw`
      UPDATE "evolution_inbound_events"
      SET "turnProcessedAt" = (${at}::timestamptz AT TIME ZONE 'UTC')
      WHERE "id" = ${event.aggregateId}
        AND "admissionSequence" IS NOT NULL AND "turnProcessedAt" IS NULL
    `;
    // Only an ordered admission has a known owner; historical rows get no notice.
    if (closed === 0) return { turnClosed: false, noticeScheduled: false };
    const inbox = await transaction.evolutionInboundEvent.findUnique({
      where: { id: event.aggregateId },
      select: { orderingUserId: true },
    });
    const conversation = inbox?.orderingUserId
      ? await transaction.conversation.findFirst({
          where: { userId: inbox.orderingUserId, status: 'ACTIVE' },
          orderBy: { createdAt: 'desc' },
          select: { id: true, userId: true },
        })
      : null;
    const noticeScheduled = conversation
      ? await scheduleTerminalNotice(
          transaction,
          conversation.userId,
          conversation.id,
          event.id,
          at,
        )
      : false;
    return { turnClosed: true, noticeScheduled };
  }
  return null;
}

async function scheduleTerminalNotice(
  transaction: Prisma.TransactionClient,
  userId: string,
  conversationId: string,
  terminatedEventId: string,
  at: Date,
): Promise<boolean> {
  const existing = await transaction.scheduledMessage.findFirst({
    where: {
      userId,
      context: { path: ['terminatedEventId'], equals: terminatedEventId },
    },
    select: { id: true },
  });
  if (existing) return true;
  const rule = await transaction.automationRule.findUnique({
    where: { code: 'DAILY_COACH' },
  });
  // Without the delivery rule the turn is still closed; the audit records it.
  if (!rule?.enabled) return false;
  await transaction.userAutomationPreference.upsert({
    where: { userId },
    update: {},
    create: { userId },
  });
  const scheduled = await transaction.scheduledMessage.create({
    data: {
      userId,
      conversationId,
      automationRuleId: rule.id,
      scheduledFor: at,
      content: ORDERED_TURN_TERMINATED_NOTICE,
      context: { source: ORDERED_TURN_TERMINATED_SOURCE, terminatedEventId },
    },
  });
  await transaction.outboxEvent.create({
    data: {
      eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
      aggregateType: 'SCHEDULED_MESSAGE',
      aggregateId: scheduled.id,
      payload: {
        scheduledMessageId: scheduled.id,
        userId,
        automationRuleId: rule.id,
      },
      availableAt: at,
      createdAt: new Date(),
    },
  });
  return true;
}
