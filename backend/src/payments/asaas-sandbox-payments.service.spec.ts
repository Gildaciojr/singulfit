import { ConfigService } from '@nestjs/config';
import { BillingService } from '../billing/billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from './payments.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { AsaasSandboxPaymentsService } from './asaas-sandbox-payments.service';

describe('Asaas Sandbox isolation fence', () => {
  it.each([
    {
      ASAAS_SANDBOX_ENABLED: 'false',
      DATABASE_URL: 'postgresql://test@127.0.0.1/singulfit_asaas_sandbox',
    },
    {
      ASAAS_SANDBOX_ENABLED: 'true',
      DATABASE_URL: 'postgresql://test@127.0.0.1/singulfit',
    },
    {
      ASAAS_SANDBOX_ENABLED: 'true',
      DATABASE_URL:
        'postgresql://test@production.example/singulfit_asaas_sandbox',
    },
    {
      ASAAS_SANDBOX_ENABLED: 'true',
      DATABASE_URL: 'postgresql://test@127.0.0.1/singulfit_asaas_sandbox',
      NODE_ENV: 'production',
    },
  ])(
    'rejects unsafe settings before billing, API or database writes: %j',
    async (settings) => {
      const billing = { getOrCreateInitialInvoice: jest.fn() };
      const service = new AsaasSandboxPaymentsService(
        new ConfigService(settings),
        {} as PrismaService,
        billing as unknown as BillingService,
        {} as PaymentsService,
        {} as PaymentSettlementService,
      );
      await expect(
        service.create('test-user', { idempotencyKey: 'test-only' }),
      ).rejects.toThrow('Asaas Sandbox');
      await expect(service.reconcile('pay_test')).rejects.toThrow(
        'Asaas Sandbox',
      );
      expect(billing.getOrCreateInitialInvoice).not.toHaveBeenCalled();
    },
  );
});
