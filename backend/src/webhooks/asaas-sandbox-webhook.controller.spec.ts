import { ConfigService } from '@nestjs/config';
import { AsaasSandboxPaymentsService } from '../payments/asaas-sandbox-payments.service';
import { AsaasSandboxWebhookController } from './asaas-sandbox-webhook.controller';

describe('Asaas Sandbox receipt notification', () => {
  const secret = 'synthetic-test-webhook-token-32-characters';
  function fixture(enabled = true) {
    const service = {
      reconcile: jest.fn().mockResolvedValue({ outcome: 'ALREADY_PROCESSED' }),
    };
    const controller = new AsaasSandboxWebhookController(
      new ConfigService({
        ASAAS_SANDBOX_ENABLED: enabled ? 'true' : 'false',
        ASAAS_SANDBOX_WEBHOOK_TOKEN: secret,
      }),
      service as unknown as AsaasSandboxPaymentsService,
    );
    return { controller, service };
  }
  it.each([undefined, '', 'incorrect'])(
    'rejects unauthenticated input before any lookup',
    async (token) => {
      const { controller, service } = fixture();
      await expect(controller.handle(token, {})).rejects.toThrow(
        'Webhook não autorizado',
      );
      expect(service.reconcile).not.toHaveBeenCalled();
    },
  );
  it('cannot be enabled merely by knowing the token', async () => {
    await expect(fixture(false).controller.handle(secret, {})).rejects.toThrow(
      'Webhook não autorizado',
    );
  });
  it('does not trust amount, reference or status from the notification', async () => {
    const { controller, service } = fixture();
    await controller.handle(secret, {
      id: 'evt_example',
      event: 'PAYMENT_RECEIVED',
      payment: {
        id: 'pay_example',
        status: 'RECEIVED',
        value: 9999,
        externalReference: 'untrusted',
      },
    });
    expect(service.reconcile).toHaveBeenCalledWith('pay_example');
  });
  it('does not acknowledge a reconciliation failure as a success', async () => {
    const { controller, service } = fixture();
    service.reconcile.mockRejectedValue(
      new Error('canonical lookup unavailable'),
    );
    await expect(
      controller.handle(secret, {
        id: 'evt_example',
        event: 'PAYMENT_RECEIVED',
        payment: { id: 'pay_example' },
      }),
    ).rejects.toThrow('canonical lookup unavailable');
  });
});
