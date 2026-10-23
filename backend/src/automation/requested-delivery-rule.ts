import type { Prisma } from '@prisma/client';
import { AUTOMATION_RULE_CODES } from './automation.constants';

/**
 * B4 (23/10): delivery rule for a reply or notice the customer's own turn
 * requested. It keeps using DAILY_COACH while that rule is enabled (unchanged
 * behavior and uniqueness space), and falls back to the dedicated
 * REQUESTED_REPLY rule when DAILY_COACH is disabled or missing — disabling the
 * proactive daily coach must not silence answers the customer asked for.
 *
 * Legitimate controls stay in force: REQUESTED_REPLY has its own enabled flag
 * (operator stop for replies), the dispatcher still requires subscription
 * access, conversation ownership and a validated requesting source, and the
 * transport kill switch still applies at send.
 */
export async function requestedDeliveryRule(
  db: Pick<Prisma.TransactionClient, 'automationRule'>,
): Promise<{ readonly id: string; readonly code: string } | null> {
  const daily = await db.automationRule.findUnique({
    where: { code: AUTOMATION_RULE_CODES.DAILY_COACH },
    select: { id: true, code: true, enabled: true },
  });
  if (daily?.enabled) return { id: daily.id, code: daily.code };
  const requested = await db.automationRule.upsert({
    where: { code: AUTOMATION_RULE_CODES.REQUESTED_REPLY },
    update: {},
    create: {
      code: AUTOMATION_RULE_CODES.REQUESTED_REPLY,
      name: 'Respostas solicitadas',
    },
    select: { id: true, code: true, enabled: true },
  });
  return requested.enabled ? { id: requested.id, code: requested.code } : null;
}

/** Rule codes whose rows may carry a requested (non-reminder) delivery. */
export const REQUESTED_DELIVERY_RULE_CODES: ReadonlySet<string> = new Set([
  AUTOMATION_RULE_CODES.DAILY_COACH,
  AUTOMATION_RULE_CODES.REQUESTED_REPLY,
]);
