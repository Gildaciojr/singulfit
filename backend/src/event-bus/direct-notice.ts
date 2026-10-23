import type { Prisma } from '@prisma/client';
import { INTERNAL_EVENT } from './event-bus.constants';
import { requestedDeliveryRule } from '../automation/requested-delivery-rule';

/**
 * One customer-facing system notice through the regular scheduled-message
 * delivery (requested delivery rule + AUTOMATION_TRIGGERED), idempotent by a
 * context key. The dispatcher recognizes these sources as requested, so a
 * customer who turned daily reminders off still receives them (subscription
 * access stays mandatory at dispatch). B4: the rule is DAILY_COACH while
 * enabled, otherwise REQUESTED_REPLY; returns false only when both are off.
 */
export async function scheduleDirectNotice(
  transaction: Prisma.TransactionClient,
  input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly content: string;
    readonly source: string;
    readonly dedupeKey: string;
    readonly dedupeValue: string;
    readonly context?: Prisma.InputJsonObject;
    readonly at: Date;
  },
): Promise<boolean> {
  const existing = await transaction.scheduledMessage.findFirst({
    where: {
      userId: input.userId,
      context: { path: [input.dedupeKey], equals: input.dedupeValue },
    },
    select: { id: true },
  });
  if (existing) return true;
  const rule = await requestedDeliveryRule(transaction);
  if (!rule) return false;
  await transaction.userAutomationPreference.upsert({
    where: { userId: input.userId },
    update: {},
    create: { userId: input.userId },
  });
  const scheduled = await transaction.scheduledMessage.create({
    data: {
      userId: input.userId,
      conversationId: input.conversationId,
      automationRuleId: rule.id,
      scheduledFor: input.at,
      content: input.content,
      context: {
        ...(input.context ?? {}),
        source: input.source,
        [input.dedupeKey]: input.dedupeValue,
      },
    },
  });
  await transaction.outboxEvent.create({
    data: {
      eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
      aggregateType: 'SCHEDULED_MESSAGE',
      aggregateId: scheduled.id,
      payload: {
        scheduledMessageId: scheduled.id,
        userId: input.userId,
        automationRuleId: rule.id,
      },
      availableAt: input.at,
      createdAt: new Date(),
    },
  });
  return true;
}
