// Read-only verification plus an authenticated unrelated event that is ignored.
async function main() {
  const webhookUrl = 'https://api.singulfit.com.br/api/v1/webhooks/asaas';
  const response = await fetch('https://api.asaas.com/v3/webhooks/2c7620fe-e131-4ae5-927a-892b69e4b365', {
    headers: { access_token: process.env.ASAAS_API_KEY, 'User-Agent': 'SingulFit-Probe/1.0' },
    signal: AbortSignal.timeout(12000), redirect: 'error',
  });
  if (!response.ok) throw new Error('provider check failed');
  const remote = await response.json();
  const events = ['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED', 'PAYMENT_REFUNDED', 'PAYMENT_PARTIALLY_REFUNDED'];
  if (remote.url !== webhookUrl || remote.enabled !== true || remote.interrupted !== false || !events.every(event => remote.events?.includes(event))) throw new Error('webhook mismatch');
  const probe = await fetch(webhookUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'asaas-access-token': process.env.ASAAS_WEBHOOK_TOKEN },
    body: JSON.stringify({ id: 'evt_singulfit_connectivity_probe', event: 'TRANSFER_DONE' }),
    signal: AbortSignal.timeout(12000), redirect: 'error',
  });
  if (probe.status !== 200 || (await probe.json()).ignored !== true) throw new Error('authenticated route failed');
  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient();
  try {
    const phone = process.env.ASAAS_ALLOWED_PHONES;
    const variants = [phone, '+' + phone, phone?.slice(2)].filter(Boolean);
    const user = await db.user.findFirst({ where: { OR: [{ phone: { in: variants } }, { phoneE164: { in: variants } }] }, select: { id: true } });
    const subscription = user ? await db.subscription.findFirst({ where: { userId: user.id }, orderBy: { updatedAt: 'desc' }, select: { status: true } }) : null;
    const created = await db.payment.count({ where: { provider: 'ASAAS' } });
    console.log(JSON.stringify({ state: 'ASAAS_WEBHOOK_AND_ROUTE_VERIFIED', pilotAccountExists: !!user, pilotSubscriptionState: subscription?.status ?? 'NO_SUBSCRIPTION', asaasPaymentCount: created }));
  } finally { await db.$disconnect(); }
}
void main().catch(() => { console.error('ASAAS_LIVE_PROBE_FAILED_NO_SECRETS_SHOWN'); process.exitCode = 1; });
