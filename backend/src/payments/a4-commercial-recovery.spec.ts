import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Currency,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { BillingService } from '../billing/billing.service';
import { InvoicesService } from '../billing/invoices.service';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionAccessService } from '../subscriptions/subscription-access.service';
import { CreditCardPaymentsService } from './credit-card-payments.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { PaymentsService } from './payments.service';
import { PixPaymentsService } from './pix-payments.service';
import type { PaymentGateway } from './gateways/payment-gateway.interface';

describe('A4 commercial recovery: synthetic provider only', () => {
  it.each([
    { amountInCents: 1 },
    { currency: 'USD' },
    { externalReference: 'pay_wrong' },
    { providerOrderId: 'ORDE_wrong' },
    { providerPaymentId: 'CHAR_wrong' },
  ])(
    'validates every available provider identity before canonical settlement: %j',
    (mismatch) => {
      const billing = new BillingService(
        {} as PrismaService,
        {} as InvoicesService,
      );
      const local = {
        amount: new Prisma.Decimal('29.90'),
        currency: 'BRL',
        externalReference: 'pay_reference',
        providerOrderId: 'ORDE_original',
        providerPaymentId: 'CHAR_original',
      };
      expect(() =>
        billing.assertCanonicalSettlement(local, {
          providerOrderId: 'ORDE_original',
          providerPaymentId: 'CHAR_original',
          externalReference: 'pay_reference',
          status: 'APPROVED',
          amountInCents: 2990,
          currency: 'BRL',
          ...mismatch,
        }),
      ).toThrow('Pagamento canônico não corresponde');
    },
  );

  it('allows a PIX QR identity to become the charge identity only within the same provider order and financial reference', () => {
    const billing = new BillingService(
      {} as PrismaService,
      {} as InvoicesService,
    );
    expect(() =>
      billing.assertCanonicalSettlement(
        {
          amount: new Prisma.Decimal('29.90'),
          currency: 'BRL',
          externalReference: 'pay_reference',
          providerOrderId: 'ORDE_original',
          providerPaymentId: 'QRCO_original',
        },
        {
          providerOrderId: 'ORDE_original',
          providerPaymentId: 'CHAR_original',
          externalReference: 'pay_reference',
          status: 'APPROVED',
          amountInCents: 2990,
          currency: 'BRL',
        },
      ),
    ).not.toThrow();
  });
  const at = new Date('2026-10-23T12:00:00Z');
  const original = {
    id: 'original-payment',
    invoiceId: 'invoice-1',
    provider: PaymentProvider.PAGBANK,
    method: PaymentMethod.PIX,
    status: PaymentStatus.PENDING,
    amount: new Prisma.Decimal('29.90'),
    currency: Currency.BRL,
    externalReference: 'pay_original',
    idempotencyKey: 'original-key',
    providerOrderId: 'ORDE_original',
    providerPaymentId: 'QRCO_original',
    pixQrCode: 'synthetic-pix',
    pixTicketUrl: 'https://synthetic.invalid/qr',
    expiresAt: new Date(at.getTime() + 30 * 60_000),
    approvedAt: at,
    invoice: { subscription: { userId: 'owner' } },
  };
  const gateway = (): PaymentGateway => ({
    provider: PaymentProvider.PAGBANK,
    createPixPayment: jest.fn(),
    createCreditCardPayment: jest.fn(),
    getPayment: jest.fn(),
  });
  beforeEach(() => jest.useFakeTimers().setSystemTime(at.getTime()));
  afterEach(() => jest.useRealTimers());

  it.each([PaymentStatus.PENDING, PaymentStatus.APPROVED])(
    'replays original PIX %s without looking for a new invoice or calling the provider',
    async (status) => {
      const billing = {
        getOrCreateInitialInvoice: jest.fn(),
        getOrCreatePayableInvoice: jest.fn(),
      };
      const payments = {
        findIdempotentForUser: jest
          .fn()
          .mockResolvedValue({ ...original, status }),
        create: jest.fn(),
      };
      const provider = gateway();
      const service = new PixPaymentsService(
        billing as unknown as BillingService,
        payments as unknown as PaymentsService,
        provider,
      );
      await expect(
        service.create('owner', {
          idempotencyKey: 'original-key',
          renewal: true,
        }),
      ).resolves.toMatchObject({ paymentId: 'original-payment', status });
      expect(billing.getOrCreatePayableInvoice).not.toHaveBeenCalled();
      expect(billing.getOrCreateInitialInvoice).not.toHaveBeenCalled();
      expect(payments.create).not.toHaveBeenCalled();
      expect(provider.createPixPayment).not.toHaveBeenCalled();
    },
  );

  it.each([
    PaymentStatus.PENDING,
    PaymentStatus.EXPIRED,
    PaymentStatus.REFUNDED,
  ])(
    'does not create another charge from a completed or expired original key (%s)',
    async (status) => {
      const payments = {
        findIdempotentForUser: jest.fn().mockResolvedValue({
          ...original,
          status,
          expiresAt: new Date(at.getTime() - 1),
        }),
      };
      const billing = { getOrCreateInitialInvoice: jest.fn() };
      const provider = gateway();
      const service = new PixPaymentsService(
        billing as unknown as BillingService,
        payments as unknown as PaymentsService,
        provider,
      );
      await expect(
        service.create('owner', { idempotencyKey: 'original-key' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(billing.getOrCreateInitialInvoice).not.toHaveBeenCalled();
      expect(provider.createPixPayment).not.toHaveBeenCalled();
    },
  );

  it('replays the original approved card after the subscription became active', async () => {
    const payments = {
      findIdempotentForUser: jest.fn().mockResolvedValue({
        ...original,
        method: PaymentMethod.CREDIT_CARD,
        status: PaymentStatus.APPROVED,
      }),
    };
    const billing = { getOrCreateInitialInvoice: jest.fn() };
    const provider = gateway();
    const service = new CreditCardPaymentsService(
      billing as unknown as BillingService,
      payments as unknown as PaymentsService,
      new ConfigService({}),
      provider,
      {} as PaymentSettlementService,
    );
    await expect(
      service.create('owner', {
        idempotencyKey: 'original-key',
        encryptedCard: 'synthetic',
        holderCpf: '12345678901',
        holderName: 'Synthetic Owner',
        installments: 1,
      }),
    ).resolves.toMatchObject({
      paymentId: 'original-payment',
      status: PaymentStatus.APPROVED,
    });
    expect(provider.createCreditCardPayment).not.toHaveBeenCalled();
    expect(billing.getOrCreateInitialInvoice).not.toHaveBeenCalled();
  });

  it.each([
    ['other-owner', PaymentMethod.PIX],
    ['owner', PaymentMethod.CREDIT_CARD],
  ] as const)(
    'rejects an idempotency key for another owner or method: %s / %s',
    async (userId, method) => {
      const prisma = {
        payment: { findUnique: jest.fn().mockResolvedValue(original) },
      };
      await expect(
        new PaymentsService(
          prisma as unknown as PrismaService,
        ).findIdempotentForUser(userId, 'original-key', method),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('uses compare-and-set so a delayed PENDING response cannot overwrite canonical approval', async () => {
    const prisma = {
      payment: {
        findUnique: jest.fn().mockResolvedValue(original),
        update: jest.fn().mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('Changed concurrently', {
            code: 'P2025',
            clientVersion: '5.22.0',
          }),
        ),
      },
    };
    const service = new PaymentsService(prisma as unknown as PrismaService);
    await expect(
      service.updateStatus(original.id, { status: PaymentStatus.PROCESSING }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: original.id, status: PaymentStatus.PENDING },
      }),
    );
  });

  it('does not expire a renewal committed after the access snapshot was read', async () => {
    const stale = {
      id: 'subscription',
      version: 3,
      status: 'ACTIVE',
      currentPeriodEnd: new Date(at.getTime() - 1),
      billingPeriodEnd: new Date(at.getTime() - 1),
      endedAt: null,
      cancelAtPeriodEnd: false,
      plan: { isActive: true },
    };
    const renewed = {
      ...stale,
      version: 4,
      currentPeriodEnd: new Date('2026-11-23T12:00:00Z'),
    };
    const prisma = {
      subscription: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(stale)
          .mockResolvedValueOnce(renewed),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    await expect(
      new SubscriptionAccessService(
        prisma as unknown as PrismaService,
      ).requireAccess('owner', at),
    ).resolves.toBe(renewed);
    expect(prisma.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          version: 3,
          currentPeriodEnd: stale.currentPeriodEnd,
        }),
      }),
    );
    expect(prisma.subscription.findFirst).toHaveBeenCalledTimes(2);
  });
});
