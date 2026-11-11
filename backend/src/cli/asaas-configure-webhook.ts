import { ConfigService } from '@nestjs/config';
import { AsaasGateway } from '../payments/asaas.gateway';
import { ASAAS_PAYMENT_EVENTS } from '../webhooks/asaas-webhook.service';

async function main() {
  const config = new ConfigService(process.env);
  const gateway = new AsaasGateway(config);
  if (gateway.environment() !== 'PRODUCTION')
    throw new Error('PRODUCTION_CONFIGURATION_REQUIRED');
  const apply = process.argv.includes('--apply');
  if (process.argv.includes('--credentials-only')) {
    const checked = await gateway.request('/webhooks?limit=1');
    if (!Array.isArray(checked.data))
      throw new Error('ASAAS_CREDENTIALS_CHECK_FAILED');
    console.log({ state: 'ASAAS_CREDENTIALS_VALID', changed: false });
    return;
  }
  const url = 'https://api.singulfit.com.br/api/v1/webhooks/asaas';
  const token = config.get<string>('ASAAS_WEBHOOK_TOKEN') ?? '';
  const email = config.get<string>('ASAAS_WEBHOOK_NOTIFICATION_EMAIL') ?? '';
  if (
    token.length < 32 ||
    token.length > 255 ||
    token === config.get<string>('ASAAS_API_KEY') ||
    !email.includes('@')
  )
    throw new Error('WEBHOOK_CONFIGURATION_MISSING');
  const check = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
  });
  if (check.status !== 401) throw new Error('PUBLIC_WEBHOOK_ROUTE_NOT_READY');
  const result = await gateway.request('/webhooks?limit=100');
  if (!Array.isArray(result.data))
    throw new Error('ASAAS_WEBHOOK_LIST_INVALID');
  const existing = result.data.filter(
    (item: { url?: string }) => item?.url === url,
  );
  if (existing.length) {
    console.log({
      state: 'WEBHOOK_ALREADY_EXISTS_REVIEW_IN_PANEL',
      matches: existing.length,
      changed: false,
    });
    return;
  }
  if (!apply) {
    console.log({ state: 'READY_TO_CREATE_WEBHOOK', changed: false });
    return;
  }
  const saved = await gateway.request('/webhooks', {
    name: 'SingulFit Pix',
    url,
    email,
    authToken: token,
    enabled: true,
    interrupted: false,
    apiVersion: 3,
    sendType: 'SEQUENTIALLY',
    events: [...ASAAS_PAYMENT_EVENTS],
  });
  if (typeof saved.id !== 'string')
    throw new Error('WEBHOOK_CREATION_OUTCOME_REQUIRES_REVIEW');
  console.log({ state: 'WEBHOOK_CREATED', id: saved.id, url });
}

void main().catch(() => {
  console.error(
    'ASAAS_WEBHOOK_CONFIGURATION_FAILED: verificar configuração e painel antes de repetir; nenhum segredo foi exibido.',
  );
  process.exitCode = 1;
});
