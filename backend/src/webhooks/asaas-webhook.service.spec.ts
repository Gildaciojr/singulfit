import { ConfigService } from '@nestjs/config';
import { AsaasWebhookService } from './asaas-webhook.service';

describe('Asaas production webhook boundary', () => {
  it.each([undefined, '', 'wrong'])(
    'rejects invalid authentication before any database write or API access',
    async (token) => {
      const prisma = { $transaction: jest.fn() };
      const gateway = { environment: jest.fn() };
      const webhook = new AsaasWebhookService(
        new ConfigService({
          ASAAS_WEBHOOK_TOKEN: 'synthetic-token-at-least-32-characters',
        }),
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
        gateway as never,
      );
      await expect(webhook.handle(token, {})).rejects.toThrow(
        'Webhook não autorizado',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(gateway.environment).not.toHaveBeenCalled();
    },
  );
  it('ignores unrelated event types without creating an activation', async () => {
    const prisma = { $transaction: jest.fn() };
    const webhook = new AsaasWebhookService(
      new ConfigService({
        ASAAS_WEBHOOK_TOKEN: 'synthetic-token-at-least-32-characters',
      }),
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      { environment: () => 'PRODUCTION' } as never,
    );
    await expect(
      webhook.handle('synthetic-token-at-least-32-characters', {
        id: 'evt_example&1',
        event: 'TRANSFER_DONE',
      }),
    ).resolves.toEqual({ received: true, ignored: true });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
