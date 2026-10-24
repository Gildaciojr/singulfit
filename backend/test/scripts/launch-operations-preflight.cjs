'use strict';
const { PrismaClient } = require('@prisma/client');
async function main() {
  if (process.env.SINGULFIT_COVERAGE_AUDIT !== 'READ_ONLY') throw new Error('AUDIT_GUARD');
  const db = new PrismaClient({ log: [] });
  try {
    const report = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '8000ms'");
      const since = new Date(Date.now() - 7 * 86400000);
      const inflight = await tx.$queryRaw`WITH inflight AS (SELECT id, (result->'durableTextOperation'->>'executionContext')::jsonb AS context FROM ai_jobs WHERE type='WORKOUT' AND status IN ('PENDING','PROCESSING') AND result ? 'durableTextOperation') SELECT count(*)::int AS legacy_inflight_count FROM inflight WHERE context->'applicationInput' IS NULL OR jsonb_typeof(context->'applicationInput') IS DISTINCT FROM 'object'`;
      const [jobs, outbox, webhooks, deliveries] = await Promise.all([
        tx.aIJob.groupBy({ by: ['type', 'status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
        tx.outboxEvent.groupBy({ by: ['eventType', 'status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
        tx.webhookEvent.groupBy({ by: ['provider', 'status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
        tx.outboundMessage.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      ]);
      return { mode: 'READ_ONLY', since: since.toISOString(), inflight, jobs, outbox, webhooks, deliveries };
    }, { timeout: 30000, maxWait: 5000 });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (report.inflight[0]?.legacy_inflight_count !== 0) process.exitCode = 2;
  } finally { await db.$disconnect(); }
}
main().catch(() => { process.stderr.write('OPERATIONS_AUDIT_FAILED: read-only audit did not complete.\n'); process.exitCode = 1; });
