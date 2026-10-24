'use strict';
// Runs inside the attested application container. Never prints credentials or
// customer identities; PostgreSQL enforces a read-only transaction.
const { PrismaClient, Prisma } = require('@prisma/client');
const dayjs = require('dayjs');

async function main() {
  if (process.env.SINGULFIT_COVERAGE_AUDIT !== 'READ_ONLY') throw new Error('AUDIT_GUARD');
  const db = new PrismaClient({ log: [] });
  try {
    const report = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '8000ms'");
      const [{ at }] = await tx.$queryRaw`SELECT now() AS at`;
      const subscriptions = await tx.subscription.findMany({
        where: { status: { in: ['ACTIVE', 'PAST_DUE'] } },
        include: { plan: true }, orderBy: { id: 'asc' }, take: 1001,
      });
      if (subscriptions.length > 1000) throw new Error('AUDIT_TOO_MANY_ROWS');
      const rows = [];
      for (const s of subscriptions) {
        const end = s.currentPeriodEnd || s.billingPeriodEnd;
        let classification;
        if (!s.plan.isActive || s.status !== 'ACTIVE' || (s.endedAt && s.endedAt <= at) || (end && end <= at)) classification = 'ALREADY_WITHOUT_ACCESS';
        else if (!end) classification = 'MISSING_ACCESS_PERIOD';
        else if (!s.activationInvoiceId) classification = 'LEGACY_WITHOUT_LEDGER_REQUIREMENT';
        else {
          const invoices = await tx.invoice.findMany({ where: { subscriptionId: s.id, status: 'PAID', payments: { some: { status: 'APPROVED' } } }, select: { paidAt: true, periodStart: true, periodEnd: true } });
          const windows = invoices.filter((i) => i.paidAt).map((i) => {
            const late = i.periodEnd <= i.paidAt;
            return { start: late ? i.paidAt : i.periodStart, end: late ? dayjs(i.paidAt).add(s.plan.billingIntervalCount, 'month').toDate() : i.periodEnd };
          }).filter((w) => w.end > w.start);
          classification = windows.some((w) => w.start <= at && at < w.end) ? 'COVERED_NOW' : windows.some((w) => w.start > at) ? 'FUTURE_ONLY_REVIEW' : 'PAID_LEDGER_GAP_REVIEW';
        }
        rows.push({ subscriptionId: s.id, status: s.status, classification });
      }
      return { at: at.toISOString(), mode: 'READ_ONLY', subscriptions: rows };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000, maxWait: 5000 });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (report.subscriptions.some((s) => ['PAID_LEDGER_GAP_REVIEW', 'FUTURE_ONLY_REVIEW', 'MISSING_ACCESS_PERIOD'].includes(s.classification))) process.exitCode = 2;
  } finally { await db.$disconnect(); }
}
main().catch(() => { process.stderr.write('COVERAGE_AUDIT_FAILED: no data was changed; verify container/schema and retry.\n'); process.exitCode = 1; });
