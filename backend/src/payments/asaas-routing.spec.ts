import { ConfigService } from '@nestjs/config';
import { PaymentsController } from './payments.controller';
import { PixPaymentsService } from './pix-payments.service';
import { CreditCardPaymentsService } from './credit-card-payments.service';
import { AsaasPaymentsService } from './asaas-payments.service';
import { collectEnvironmentIssues } from '../production/environment.validation';
import { RUNTIME_MODE } from '../production/runtime-mode';

describe('Asaas checkout routing and configuration', () => {
  it('routes restored Pix purchases to PagBank and enables its card public key', async () => {
    const pagbank = { create: jest.fn().mockResolvedValue({ provider: 'PAGBANK' }) };
    const asaas = { create: jest.fn() };
    const config = new ConfigService({
      PAYMENTS_PIX_PROVIDER: 'PAGBANK',
      CREDIT_CARD_PAYMENTS_ENABLED: 'true',
      ASAAS_ROLLOUT_MODE: 'OFF',
      PAGBANK_PUBLIC_KEY: 'public-key-fixture',
    });
    const card = new CreditCardPaymentsService({} as never, {} as never, config, {} as never, {} as never);
    const controller = new PaymentsController(pagbank as unknown as PixPaymentsService, card, asaas as unknown as AsaasPaymentsService, config);
    await expect(controller.createPix({ userId: 'buyer' } as never, { idempotencyKey: 'restored-order' })).resolves.toEqual({ provider: 'PAGBANK' });
    expect(pagbank.create).toHaveBeenCalledWith('buyer', { idempotencyKey: 'restored-order' });
    expect(asaas.create).not.toHaveBeenCalled();
    expect(controller.getCreditCardPublicKey()).toEqual({ publicKey: 'public-key-fixture' });
  });
  it('routes the existing checkout endpoint exclusively to the selected Asaas provider', async () => {
    const pagbank = { create: jest.fn() };
    const asaas = {
      create: jest.fn().mockResolvedValue({ provider: 'ASAAS' }),
    };
    const controller = new PaymentsController(
      pagbank as unknown as PixPaymentsService,
      {} as CreditCardPaymentsService,
      asaas as unknown as AsaasPaymentsService,
      new ConfigService({ PAYMENTS_PIX_PROVIDER: 'ASAAS' }),
    );
    await expect(
      controller.createPix({ userId: 'buyer' } as never, {
        idempotencyKey: 'order',
      }),
    ).resolves.toEqual({ provider: 'ASAAS' });
    expect(pagbank.create).not.toHaveBeenCalled();
    expect(asaas.create).toHaveBeenCalledWith('buyer', {
      idempotencyKey: 'order',
    });
  });
  it('rejects public-key and card creation before creating an invoice when Asaas is selected', async () => {
    const card = new CreditCardPaymentsService(
      {} as never,
      {} as never,
      new ConfigService({ PAYMENTS_PIX_PROVIDER: 'ASAAS' }),
      {} as never,
      {} as never,
    );
    expect(() => card.getPublicKey()).toThrow(
      'Pagamento por cartão indisponível',
    );
    await expect(card.create('buyer', {} as never)).rejects.toThrow(
      'Pagamento por cartão indisponível',
    );
  });
  it.each([
    { ASAAS_ENVIRONMENT: 'PRODUCTION', ASAAS_API_KEY: '$aact_hmlg_fixture' },
    { ASAAS_ENVIRONMENT: 'SANDBOX', ASAAS_API_KEY: '$aact_prod_fixture' },
    {
      ASAAS_ENVIRONMENT: 'PRODUCTION',
      ASAAS_API_KEY: '$aact_prod_fixture',
      ASAAS_PRODUCTION_ENABLED: 'true',
      ASAAS_WEBHOOK_TOKEN: 'short',
    },
  ])(
    'rejects mismatched credentials and webhook secrets at startup: %j',
    (input) => {
      const issues = collectEnvironmentIssues(
        {
          PAYMENTS_PIX_PROVIDER: 'ASAAS',
          CREDIT_CARD_PAYMENTS_ENABLED: 'false',
          ...input,
        },
        RUNTIME_MODE.API,
      );
      expect(
        issues.some((issue) => issue.toLowerCase().includes('asaas')),
      ).toBe(true);
      expect(JSON.stringify(issues)).not.toContain(input.ASAAS_API_KEY);
    },
  );
});
