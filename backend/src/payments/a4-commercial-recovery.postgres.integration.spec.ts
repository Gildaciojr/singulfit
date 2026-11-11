import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentProvider, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { BillingService } from '../billing/billing.service';
import { InvoicesService } from '../billing/invoices.service';
import { EventBusService } from '../event-bus/event-bus.service';
import { AuditService } from '../observability/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionAccessService } from '../subscriptions/subscription-access.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { fundedActivationCycle } from '../subscriptions/subscription-activation-cycle.policy';
import type {
  CanonicalGatewayPayment,
  PaymentGateway,
} from './gateways/payment-gateway.interface';
import { PaymentSettlementService } from './payment-settlement.service';
import { PaymentsService } from './payments.service';
import { PixPaymentsService } from './pix-payments.service';
import { AsaasSandboxPaymentsService } from './asaas-sandbox-payments.service';
import { AsaasSandboxWebhookController } from '../webhooks/asaas-sandbox-webhook.controller';
import { AsaasGateway } from './asaas.gateway';
import { AsaasPaymentsService } from './asaas-payments.service';
import { AsaasWebhookService } from '../webhooks/asaas-webhook.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';

const asaasDatabaseUrl = process.env.SINGULFIT_ASAAS_DATABASE_URL;
const databaseUrl = asaasDatabaseUrl ?? process.env.SINGULFIT_A4_DATABASE_URL;
(databaseUrl ? describe : describe.skip)(
  'A4 checkout and settlement: exclusive local PostgreSQL, synthetic gateway',
  () => {
    let db: PrismaClient;
    let billing: BillingService;
    let payments: PaymentsService;
    let subscriptions: SubscriptionsService;
    let settlement: PaymentSettlementService;
    let userId: string;
    let planId: string;
    let subscriptionId: string;
    let invoiceId: string;
    let paymentId: string;
    let canonical: CanonicalGatewayPayment;
    let at: Date;
    beforeAll(async () => {
      const target = new URL(databaseUrl!);
      if (
        !['127.0.0.1', 'localhost'].includes(target.hostname) ||
        target.port !== '55473' ||
        target.pathname !==
          (asaasDatabaseUrl
            ? '/singulfit_asaas_sandbox'
            : '/singulfit_macro_consolidated_a2') ||
        target.search !== '?schema=public' ||
        target.username !== 'codex_a2'
      ) {
        throw new Error(
          'Only the explicitly isolated local A4 database is allowed',
        );
      }
      db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
      await db.$connect();
      const prisma = db as unknown as PrismaService;
      const invoices = new InvoicesService(prisma);
      billing = new BillingService(prisma, invoices);
      payments = new PaymentsService(prisma);
      const audit = new AuditService(prisma);
      subscriptions = new SubscriptionsService(
        prisma,
        new ConfigService({ SUBSCRIPTION_GRACE_PERIOD_DAYS: '3' }),
        new SubscriptionAccessService(prisma),
        audit,
      );
      settlement = new PaymentSettlementService(
        prisma,
        billing,
        payments,
        invoices,
        subscriptions,
        audit,
        new EventBusService(prisma),
      );
    });
    beforeEach(async () => {
      userId = planId = subscriptionId = invoiceId = paymentId = '';
      at = new Date();
      const suffix = randomUUID();
      userId = (
        await db.user.create({
          data: {
            name: 'Synthetic A4',
            email: `${suffix}@synthetic.invalid`,
            cpf: '12345678901',
            phone:
              '+55119' +
              BigInt('0x' + suffix.replace(/-/g, '').slice(0, 12))
                .toString()
                .padStart(8, '0')
                .slice(0, 8),
            onboardingCompleted: true,
          },
        })
      ).id;
      planId = (
        await db.plan.create({
          data: {
            type: 'BASIC',
            contractVersion: `a4-${suffix}`,
            name: 'A4 isolated historical contract',
            price: '29.90',
            imageLimit: 5,
          },
        })
      ).id;
      subscriptionId = (
        await db.subscription.create({
          data: { userId, planId, amount: '29.90' },
        })
      ).id;
      const invoice = await billing.getOrCreateInitialInvoice(userId);
      invoiceId = invoice.invoice.id;
      const payment = await payments.create({
        invoiceId,
        amount: '29.90',
        provider: PaymentProvider.PAGBANK,
        method: 'PIX',
        idempotencyKey: `a4-${suffix}`,
      });
      paymentId = payment.id;
      canonical = {
        providerOrderId: `ORDE_${suffix}`,
        providerPaymentId: `CHAR_${suffix}`,
        externalReference: payment.externalReference,
        status: 'APPROVED',
        amountInCents: 2990,
        currency: 'BRL',
        approvedAt: at,
      };
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      const ownPaymentIds = await db.payment.findMany({
        where: { invoice: { subscriptionId } },
        select: { providerPaymentId: true },
      });
      const ownHooks = await db.webhookEvent.findMany({
        where: {
          provider: 'ASAAS',
          resourceId: {
            in: ownPaymentIds.flatMap((p) =>
              p.providerPaymentId ? [p.providerPaymentId] : [],
            ),
          },
        },
        select: { id: true },
      });
      await db.outboxEvent.deleteMany({
        where: {
          aggregateType: 'WEBHOOK_EVENT',
          aggregateId: { in: ownHooks.map((hook) => hook.id) },
        },
      });
      await db.webhookEvent.deleteMany({
        where: { id: { in: ownHooks.map((hook) => hook.id) } },
      });
      if (!userId) return;
      await db.outboxEvent.deleteMany({
        where: { payload: { path: ['userId'], equals: userId } },
      });
      await db.auditLog.deleteMany({ where: { userId } });
      if (subscriptionId) {
        await db.subscription.updateMany({
          where: { id: subscriptionId },
          data: { activationInvoiceId: null },
        });
        await db.payment.deleteMany({ where: { invoice: { subscriptionId } } });
        await db.invoice.deleteMany({ where: { subscriptionId } });
        await db.subscription.deleteMany({ where: { id: subscriptionId } });
      }
      await db.user.deleteMany({ where: { id: userId } });
      if (planId) await db.plan.deleteMany({ where: { id: planId } });
    });
    afterAll(async () => {
      await db?.$disconnect();
    });

    async function integratedAsaas() {
      await db.payment.delete({ where: { id: paymentId } });
      const chargeId = 'pay_' + randomUUID().replaceAll('-', '');
      const customerId = 'cus_' + randomUUID().replaceAll('-', '');
      const state = {
        reference: '',
        status: 'PENDING',
        creates: 0,
        value: 29.9,
        refunds: [] as { status: string; value: number }[],
        failCreationResponse: false,
      };
      const paymentDate = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(at);
      jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (resource, options) => {
          const url = String(resource);
          if (!url.startsWith('https://api-sandbox.asaas.com/v3/'))
            throw new Error('Unexpected external request blocked');
          if (url.includes('/customers?'))
            return Response.json({ data: [], hasMore: false });
          if (url.endsWith('/customers') && options?.method === 'POST')
            return Response.json({ id: customerId });
          if (url.endsWith('/payments') && options?.method === 'POST') {
            state.creates++;
            const payload = JSON.parse(options.body as string) as {
              externalReference: string;
            };
            state.reference = payload.externalReference;
            if (state.failCreationResponse)
              throw new Error(
                'Server accepted request but client lost response',
              );
            return Response.json({ id: chargeId });
          }
          if (url.includes('/payments?'))
            return Response.json({
              data: state.reference
                ? [
                    {
                      id: chargeId,
                      billingType: 'PIX',
                      externalReference: state.reference,
                    },
                  ]
                : [],
              hasMore: false,
            });
          if (url.endsWith('/pixQrCode'))
            return Response.json({
              payload: '000201synthetic',
              encodedImage: 'c3ludGhldGlj',
              expirationDate: '2027-11-11 23:59:59',
            });
          if (url.endsWith('/payments/' + chargeId))
            return Response.json({
              id: chargeId,
              customer: customerId,
              externalReference: state.reference,
              billingType: 'PIX',
              value: state.value,
              status: state.status,
              paymentDate,
              refunds: state.refunds,
            });
          throw new Error('Unexpected external request blocked');
        });
      const config = new ConfigService({
        DATABASE_URL: databaseUrl,
        NODE_ENV: 'test',
        ASAAS_ENVIRONMENT: 'SANDBOX',
        ASAAS_API_KEY: '$aact_hmlg_synthetic',
        ASAAS_WEBHOOK_TOKEN: 'synthetic-asaas-webhook-secret-32-characters',
      });
      const prisma = db as unknown as PrismaService;
      const gateway = new AsaasGateway(config);
      const service = new AsaasPaymentsService(
        prisma,
        billing,
        payments,
        gateway,
        settlement,
      );
      const webhook = new AsaasWebhookService(
        config,
        prisma,
        new WebhookEventsService(prisma, config),
        new EventBusService(prisma),
        service,
        gateway,
      );
      const input = { idempotencyKey: 'asaas-live-flow-' + randomUUID() };
      async function notify(
        action: string,
        eventId = 'evt_' + randomUUID() + '&1',
      ) {
        const body = {
          id: eventId,
          event: action,
          payment: { id: chargeId, value: 1 },
        };
        const result = await webhook.handle(
          'synthetic-asaas-webhook-secret-32-characters',
          body,
        );
        const saved = await db.webhookEvent.findUniqueOrThrow({
          where: {
            provider_eventKey: {
              provider: 'ASAAS',
              eventKey: 'SANDBOX:' + eventId,
            },
          },
        });
        return { saved, result, body };
      }
      return { state, service, webhook, input, notify, chargeId };
    }

    (asaasDatabaseUrl ? it : it.skip)(
      'durably queues Asaas receipts, retries eventual consistency and activates once through the real service',
      async () => {
        const f = await integratedAsaas();
        await f.service.create(userId, f.input);
        await f.service.create(userId, f.input);
        expect(f.state.creates).toBe(1);
        const event = await f.notify('PAYMENT_RECEIVED');
        expect(event.result).toMatchObject({
          received: true,
          queued: true,
          duplicated: false,
        });
        const replay = await f.webhook.handle(
          'synthetic-asaas-webhook-secret-32-characters',
          event.body,
        );
        expect(replay).toMatchObject({ duplicated: true });
        expect(
          (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
            .status,
        ).toBe('OPEN');
        await expect(
          f.webhook.processQueuedEvent(event.saved.id),
        ).rejects.toThrow('ASAAS_RECONCILIATION_FAILED');
        expect(
          (
            await db.webhookEvent.findUniqueOrThrow({
              where: { id: event.saved.id },
            })
          ).status,
        ).toBe('FAILED');
        f.state.status = 'RECEIVED';
        await f.webhook.processQueuedEvent(event.saved.id);
        await f.webhook.processQueuedEvent(event.saved.id);
        expect(
          (
            await db.subscription.findUniqueOrThrow({
              where: { id: subscriptionId },
            })
          ).status,
        ).toBe('ACTIVE');
        expect(
          await db.outboxEvent.count({
            where: {
              eventType: 'SUBSCRIPTION_ACTIVATED',
              aggregateId: invoiceId,
            },
          }),
        ).toBe(1);
        expect(
          await db.auditLog.count({
            where: { userId, action: 'PAYMENT_APPROVED' },
          }),
        ).toBe(1);
      },
    );

    (asaasDatabaseUrl ? it : it.skip)(
      'recovers a remote Asaas charge after response loss using GET only',
      async () => {
        const f = await integratedAsaas();
        f.state.failCreationResponse = true;
        await expect(f.service.create(userId, f.input)).rejects.toThrow(
          'ASAAS_WRITE_OUTCOME_UNKNOWN',
        );
        await f.service.create(userId, f.input);
        expect(f.state.creates).toBe(1);
        expect(await db.payment.count({ where: { invoiceId } })).toBe(1);
        expect(
          (await db.payment.findFirstOrThrow({ where: { invoiceId } }))
            .providerPaymentId,
        ).toBe(f.chargeId);
      },
    );

    (asaasDatabaseUrl ? it : it.skip)(
      'reconciles partial and total Asaas refunds and cannot reactivate from a late receipt',
      async () => {
        const f = await integratedAsaas();
        await f.service.create(userId, f.input);
        f.state.status = 'RECEIVED';
        await f.service.reconcile(f.chargeId);
        f.state.refunds = [
          { status: 'DONE', value: 1 },
          { status: 'PENDING', value: 28.9 },
        ];
        const partial = await f.notify('PAYMENT_PARTIALLY_REFUNDED');
        await f.webhook.processQueuedEvent(partial.saved.id);
        expect(
          (await db.payment.findFirstOrThrow({ where: { invoiceId } }))
            .metadata,
        ).toMatchObject({ asaasRefund: { refundedInCents: 100 } });
        f.state.status = 'REFUNDED';
        f.state.refunds = [
          { status: 'DONE', value: 1 },
          { status: 'DONE', value: 28.9 },
        ];
        const full = await f.notify('PAYMENT_REFUNDED');
        await f.webhook.processQueuedEvent(full.saved.id);
        expect(
          (await db.payment.findFirstOrThrow({ where: { invoiceId } })).status,
        ).toBe('REFUNDED');
        expect(
          (
            await db.subscription.findUniqueOrThrow({
              where: { id: subscriptionId },
            })
          ).status,
        ).not.toBe('ACTIVE');
        const late = await f.notify('PAYMENT_RECEIVED');
        await f.webhook.processQueuedEvent(late.saved.id);
        expect(
          (
            await db.subscription.findUniqueOrThrow({
              where: { id: subscriptionId },
            })
          ).status,
        ).not.toBe('ACTIVE');
        expect(
          await db.outboxEvent.count({
            where: {
              eventType: 'SUBSCRIPTION_ACTIVATED',
              aggregateId: invoiceId,
            },
          }),
        ).toBe(1);
      },
    );

    (asaasDatabaseUrl ? it : it.skip)(
      'receives a refund before approval without granting an unfunded cycle',
      async () => {
        const f = await integratedAsaas();
        await f.service.create(userId, f.input);
        f.state.status = 'REFUNDED';
        f.state.refunds = [{ status: 'DONE', value: 29.9 }];
        const event = await f.notify('PAYMENT_REFUNDED');
        await f.webhook.processQueuedEvent(event.saved.id);
        expect(
          (await db.payment.findFirstOrThrow({ where: { invoiceId } })).status,
        ).toBe('REFUNDED');
        expect(
          await db.outboxEvent.count({
            where: {
              eventType: 'SUBSCRIPTION_ACTIVATED',
              aggregateId: invoiceId,
            },
          }),
        ).toBe(0);
      },
    );

    (asaasDatabaseUrl ? it : it.skip)(
      'creates Pix through the sandbox service and accepts concurrent webhook receipts exactly once',
      async () => {
        await db.payment.delete({ where: { id: paymentId } });
        const chargeId = 'pay_' + randomUUID().replaceAll('-', '');
        let reference = '';
        let received = false;
        const remoteCreates: string[] = [];
        const transport = jest
          .spyOn(globalThis, 'fetch')
          .mockImplementation(async (resource, options) => {
            const url = String(resource);
            expect(url.startsWith('https://api-sandbox.asaas.com/v3/')).toBe(
              true,
            );
            if (url.endsWith('/customers') && options?.method === 'POST') {
              remoteCreates.push('customer');
              return Response.json({ id: 'cus_synthetic' });
            }
            if (url.endsWith('/lean/payments') && options?.method === 'POST') {
              const payload = JSON.parse(options.body as string) as {
                externalReference: string;
                value: number;
              };
              expect(payload.value).toBe(29.9);
              reference = payload.externalReference;
              remoteCreates.push('charge');
              return Response.json({ id: chargeId });
            }
            if (url.endsWith('/pixQrCode'))
              return Response.json({
                payload: '000201synthetic',
                encodedImage: 'c3ludGhldGlj',
                expirationDate: '2099-12-31 23:59:59',
              });
            if (url.endsWith('/payments/' + chargeId))
              return Response.json({
                id: chargeId,
                customer: 'cus_synthetic',
                externalReference: reference,
                billingType: 'PIX',
                value: 29.9,
                status: received ? 'RECEIVED' : 'PENDING',
                paymentDate: new Intl.DateTimeFormat('sv-SE', {
                  timeZone: 'America/Sao_Paulo',
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                }).format(at),
              });
            throw new Error('Unexpected external request blocked');
          });
        const config = new ConfigService({
          DATABASE_URL: databaseUrl,
          NODE_ENV: 'test',
          ASAAS_SANDBOX_ENABLED: 'true',
          ASAAS_SANDBOX_API_KEY: '$aact_hmlg_synthetic',
          ASAAS_SANDBOX_WEBHOOK_TOKEN:
            'synthetic-webhook-secret-at-least-32-characters',
        });
        const service = new AsaasSandboxPaymentsService(
          config,
          db as unknown as PrismaService,
          billing,
          payments,
          settlement,
        );
        const input = { idempotencyKey: 'asaas-integration-' + randomUUID() };
        const pix = await service.create(userId, input);
        await service.create(userId, input);
        expect(remoteCreates).toEqual(['customer', 'charge']);
        expect(pix).toMatchObject({ invoiceId, provider: 'ASAAS' });
        expect(
          (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
            .status,
        ).toBe('OPEN');
        const webhook = new AsaasSandboxWebhookController(config, service);
        const body = {
          id: 'evt_synthetic',
          event: 'PAYMENT_RECEIVED',
          payment: { id: chargeId, value: 1 },
        };
        await webhook.handle(
          'synthetic-webhook-secret-at-least-32-characters',
          body,
        );
        expect(
          (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
            .status,
        ).toBe('OPEN');
        received = true;
        await Promise.all([
          webhook.handle(
            'synthetic-webhook-secret-at-least-32-characters',
            body,
          ),
          webhook.handle(
            'synthetic-webhook-secret-at-least-32-characters',
            body,
          ),
        ]);
        await webhook.handle(
          'synthetic-webhook-secret-at-least-32-characters',
          body,
        );
        expect(
          (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
            .status,
        ).toBe('PAID');
        expect(
          (
            await db.subscription.findUniqueOrThrow({
              where: { id: subscriptionId },
            })
          ).status,
        ).toBe('ACTIVE');
        const events = await db.outboxEvent.findMany({
          where: { payload: { path: ['userId'], equals: userId } },
        });
        expect(
          events.filter(
            (event) => event.eventType === 'SUBSCRIPTION_ACTIVATED',
          ),
        ).toHaveLength(1);
        expect(
          events.filter((event) => event.eventType === 'PAYMENT_APPROVED'),
        ).toHaveLength(1);
        expect(transport).toHaveBeenCalled();
      },
    );

    it('settles repeated Asaas receipts once and keeps provider identity in the outbox', async () => {
      const chargeId = 'pay_' + randomUUID().replaceAll('-', '');
      canonical = {
        ...canonical,
        providerOrderId: chargeId,
        providerPaymentId: chargeId,
      };
      await db.payment.update({
        where: { id: paymentId },
        data: {
          provider: PaymentProvider.ASAAS,
          providerOrderId: chargeId,
          providerPaymentId: chargeId,
        },
      });
      await expect(settlement.settlePagBankPayment(canonical)).resolves.toBe(
        'PAYMENT_NOT_FOUND',
      );
      await Promise.all([
        settlement.settleAsaasPayment(canonical),
        settlement.settleAsaasPayment(canonical),
      ]);
      await expect(settlement.settleAsaasPayment(canonical)).resolves.toBe(
        'ALREADY_PROCESSED',
      );
      expect(
        (
          await db.subscription.findUniqueOrThrow({
            where: { id: subscriptionId },
          })
        ).status,
      ).toBe('ACTIVE');
      const events = await db.outboxEvent.findMany({
        where: { payload: { path: ['userId'], equals: userId } },
      });
      expect(events).toHaveLength(2);
      expect(
        events.find((event) => event.eventType === 'PAYMENT_APPROVED')?.payload,
      ).toMatchObject({ provider: 'ASAAS' });
      expect(await db.auditLog.count({ where: { userId } })).toBe(2);
    });

    it('cannot use a different Asaas charge or reference to activate a local invoice', async () => {
      const chargeId = 'pay_' + randomUUID().replaceAll('-', '');
      await db.payment.update({
        where: { id: paymentId },
        data: {
          provider: PaymentProvider.ASAAS,
          providerOrderId: chargeId,
          providerPaymentId: chargeId,
        },
      });
      await expect(
        settlement.settleAsaasPayment({
          ...canonical,
          providerOrderId: chargeId,
          providerPaymentId: 'pay_other',
        }),
      ).resolves.toBe('PAYMENT_NOT_FOUND');
      expect(
        (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
          .status,
      ).toBe('OPEN');
    });

    it('creates a new future PIX expiration, replays its key, and rejects a parallel different key', async () => {
      await payments.updateStatus(paymentId, {
        status: 'PENDING',
        expiresAt: new Date(at.getTime() - 1000).toISOString(),
      });
      const createPixPayment: PaymentGateway['createPixPayment'] = jest.fn(
        async (input) => ({
          providerOrderId: `ORDE_${randomUUID()}`,
          providerPaymentId: `QRCO_${randomUUID()}`,
          qrCode: 'synthetic-only',
          qrCodeImageUrl: 'https://synthetic.invalid/qr',
          expiresAt: input.expirationDate,
        }),
      );
      const gateway: PaymentGateway = {
        provider: PaymentProvider.PAGBANK,
        createPixPayment,
        createCreditCardPayment: jest.fn(),
        getPayment: jest.fn(),
      };
      const pix = new PixPaymentsService(billing, payments, gateway);
      const request = { idempotencyKey: `a4-retry-${randomUUID()}` };
      const result = await pix.create(userId, request);
      expect(new Date(result.expiresAt).getTime()).toBeGreaterThan(
        at.getTime() + 29 * 60_000,
      );
      expect(
        (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
          .status,
      ).toBe('EXPIRED');
      expect(await pix.create(userId, request)).toEqual(result);
      await expect(
        pix.create(userId, { idempotencyKey: `a4-conflict-${randomUUID()}` }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(createPixPayment).toHaveBeenCalledTimes(1);
      expect(await db.payment.count({ where: { invoiceId } })).toBe(2);
    });

    it.each([
      { amountInCents: 1 },
      { currency: 'USD' },
      { externalReference: 'pay_wrong_reference' },
    ])(
      'rejects divergent canonical settlement fields without admitting effects: %j',
      async (mismatch) => {
        await payments.updateStatus(paymentId, {
          status: 'PENDING',
          providerOrderId: canonical.providerOrderId,
        });
        await expect(
          settlement.settlePagBankPayment({ ...canonical, ...mismatch }),
        ).rejects.toThrow('Pagamento canônico não corresponde');
        expect(
          (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
            .status,
        ).toBe('OPEN');
        expect(
          (
            await db.subscription.findUniqueOrThrow({
              where: { id: subscriptionId },
            })
          ).status,
        ).toBe('PENDING_PAYMENT');
        expect(
          await db.outboxEvent.count({
            where: { payload: { path: ['userId'], equals: userId } },
          }),
        ).toBe(0);
      },
    );

    it('settles concurrent duplicate confirmations once, including audit, activation and outbox', async () => {
      await Promise.all([
        settlement.settlePagBankPayment(canonical),
        settlement.settlePagBankPayment(canonical),
      ]);
      const current = await db.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
      });

      expect(current.status).toBe('ACTIVE');
      expect(current.version).toBe(2);
      expect(await db.auditLog.count({ where: { userId } })).toBe(2);
      expect(
        await db.outboxEvent.count({
          where: { payload: { path: ['userId'], equals: userId } },
        }),
      ).toBe(2);
      expect(
        (await db.user.findUniqueOrThrow({ where: { id: userId } }))
          .onboardingCompleted,
      ).toBe(true);
    });

    it.each(['REJECTED', 'CANCELED'] as const)(
      'applies a canonical %s after PENDING without activating the subscription',
      async (status) => {
        await payments.updateStatus(paymentId, { status: 'PENDING' });
        expect(
          await settlement.settlePagBankPayment({
            ...canonical,
            status,
            approvedAt: undefined,
          }),
        ).toBe('STATUS_UPDATED');
        expect(
          await settlement.settlePagBankPayment({
            ...canonical,
            status,
            approvedAt: undefined,
          }),
        ).toBe('ALREADY_PROCESSED');
        expect(
          (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
            .status,
        ).toBe(status);
        expect(
          (
            await db.subscription.findUniqueOrThrow({
              where: { id: subscriptionId },
            })
          ).status,
        ).toBe('PENDING_PAYMENT');
        expect(
          await db.outboxEvent.count({
            where: { payload: { path: ['userId'], equals: userId } },
          }),
        ).toBe(0);
      },
    );

    it.each(['REJECTED', 'CANCELED'] as const)(
      'does not regress APPROVED or revoke access from a delayed %s',
      async (status) => {
        await settlement.settlePagBankPayment(canonical);
        const before = await db.subscription.findUniqueOrThrow({
          where: { id: subscriptionId },
        });
        if (status === 'CANCELED') {
          await expect(
            settlement.settlePagBankPayment({ ...canonical, status }),
          ).rejects.toThrow('sem prova canônica do valor devolvido');
        } else {
          expect(
            await settlement.settlePagBankPayment({ ...canonical, status }),
          ).toBe('IGNORED_STATUS');
        }
        expect(
          (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
            .status,
        ).toBe('APPROVED');
        expect(
          await db.subscription.findUniqueOrThrow({
            where: { id: subscriptionId },
          }),
        ).toEqual(before);
      },
    );

    it.each([
      { amountInCents: 1 },
      { currency: 'USD' },
      { externalReference: 'wrong-negative-reference' },
    ])(
      'validates canonical identity and amount before negative updates: %j',
      async (mismatch) => {
        await payments.updateStatus(paymentId, {
          status: 'PENDING',
          providerOrderId: canonical.providerOrderId,
        });
        await expect(
          settlement.settlePagBankPayment({
            ...canonical,
            ...mismatch,
            status: 'REJECTED',
          }),
        ).rejects.toThrow('Pagamento canônico não corresponde');
        expect(
          (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
            .status,
        ).toBe('PENDING');
      },
    );

    it.each(['REJECTED', 'CANCELED'] as const)(
      'does not regress REFUNDED or reactivate access from a delayed %s',
      async (status) => {
        await settlement.settlePagBankPayment(canonical);
        await payments.updateStatus(paymentId, { status: 'REFUNDED' });
        await subscriptions.cancelSubscription(subscriptionId, 'IMMEDIATE');
        const before = await db.subscription.findUniqueOrThrow({
          where: { id: subscriptionId },
        });
        expect(
          await settlement.settlePagBankPayment({ ...canonical, status }),
        ).toBe('IGNORED_STATUS');
        expect(
          (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
            .status,
        ).toBe('REFUNDED');
        await expect(
          settlement.settlePagBankPayment(canonical),
        ).rejects.toThrow('Transição de pagamento inválida');
        expect(
          await db.subscription.findUniqueOrThrow({
            where: { id: subscriptionId },
          }),
        ).toEqual(before);
      },
    );

    it('records a partial refund without removing access or undoing a later user cancellation', async () => {
      await settlement.settlePagBankPayment(canonical);
      const partial = {
        ...canonical,
        amountSummary: {
          totalInCents: 2990,
          paidInCents: 2990,
          refundedInCents: 500,
        },
      };
      expect(await settlement.settlePagBankPayment(partial)).toBe(
        'STATUS_UPDATED',
      );
      const access = new SubscriptionAccessService(
        db as unknown as PrismaService,
      );
      await expect(access.requireAccess(userId)).resolves.toMatchObject({
        id: subscriptionId,
      });
      const payment = await db.payment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      expect(payment.status).toBe('APPROVED');
      expect(payment.metadata).toMatchObject({
        pagbankRefund: partial.amountSummary,
      });
      expect(await settlement.settlePagBankPayment(partial)).toBe(
        'ALREADY_PROCESSED',
      );
      await subscriptions.cancelSubscription(subscriptionId, 'IMMEDIATE');
      await settlement.settlePagBankPayment({
        ...partial,
        amountSummary: { ...partial.amountSummary, refundedInCents: 1000 },
      });
      await expect(access.requireAccess(userId)).rejects.toThrow();
      expect(
        (
          await db.subscription.findUniqueOrThrow({
            where: { id: subscriptionId },
          })
        ).status,
      ).toBe('CANCELED');
    });

    it('removes access only after full refund evidence, and repeated or stale partial evidence never reactivates it', async () => {
      await settlement.settlePagBankPayment(canonical);
      const full = {
        ...canonical,
        status: 'CANCELED' as const,
        amountSummary: {
          totalInCents: 2990,
          paidInCents: 2990,
          refundedInCents: 2990,
        },
      };
      expect(await settlement.settlePagBankPayment(full)).toBe('REFUNDED');
      await expect(
        new SubscriptionAccessService(
          db as unknown as PrismaService,
        ).requireAccess(userId),
      ).rejects.toThrow();
      const audits = await db.auditLog.count({ where: { userId } });
      expect(await settlement.settlePagBankPayment(full)).toBe(
        'ALREADY_PROCESSED',
      );
      expect(await db.auditLog.count({ where: { userId } })).toBe(audits);
      expect(
        await settlement.settlePagBankPayment({
          ...canonical,
          amountSummary: { ...full.amountSummary, refundedInCents: 500 },
        }),
      ).toBe('ALREADY_PROCESSED');
      expect(
        (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
          .status,
      ).toBe('REFUNDED');
    });

    it('records a full refund received before the approval notification without ever granting access', async () => {
      expect(
        await settlement.settlePagBankPayment({
          ...canonical,
          status: 'CANCELED',
          amountSummary: {
            totalInCents: 2990,
            paidInCents: 2990,
            refundedInCents: 2990,
          },
        }),
      ).toBe('REFUNDED');
      expect(
        (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
          .status,
      ).toBe('REFUNDED');
      expect(
        await db.outboxEvent.count({
          where: { payload: { path: ['userId'], equals: userId } },
        }),
      ).toBe(0);
      await expect(
        new SubscriptionAccessService(
          db as unknown as PrismaService,
        ).requireAccess(userId),
      ).rejects.toThrow();
    });

    it.each([
      { amountInCents: 1 },
      { currency: 'USD' },
      { externalReference: 'wrong-refund-reference' },
    ])(
      'rejects refund evidence for another financial identity before removing access: %j',
      async (mismatch) => {
        await settlement.settlePagBankPayment(canonical);
        await expect(
          settlement.settlePagBankPayment({
            ...canonical,
            ...mismatch,
            status: 'CANCELED',
            amountSummary: {
              totalInCents: 2990,
              paidInCents: 2990,
              refundedInCents: 2990,
            },
          }),
        ).rejects.toThrow();
        await expect(
          new SubscriptionAccessService(
            db as unknown as PrismaService,
          ).requireAccess(userId),
        ).resolves.toMatchObject({ id: subscriptionId });
        expect(
          (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
            .status,
        ).toBe('APPROVED');
      },
    );

    it('preserves the current paid cycle when a prepaid future cycle is fully refunded', async () => {
      await settlement.settlePagBankPayment(canonical);
      const renewal = await billing.getOrCreatePayableInvoice(userId);
      const payment = await payments.create({
        invoiceId: renewal.invoice.id,
        amount: '29.90',
        provider: PaymentProvider.PAGBANK,
        method: 'PIX',
        idempotencyKey: `a4-future-${randomUUID()}`,
      });
      const future = {
        ...canonical,
        externalReference: payment.externalReference,
        providerOrderId: `ORDE_${randomUUID()}`,
        providerPaymentId: `CHAR_${randomUUID()}`,
      };
      await settlement.settlePagBankPayment(future);
      await settlement.settlePagBankPayment({
        ...future,
        status: 'CANCELED',
        amountSummary: {
          totalInCents: 2990,
          paidInCents: 2990,
          refundedInCents: 2990,
        },
      });
      const access = new SubscriptionAccessService(
        db as unknown as PrismaService,
      );
      await expect(access.requireAccess(userId)).resolves.toMatchObject({
        id: subscriptionId,
      });
      await expect(
        access.requireAccess(userId, renewal.invoice.periodStart),
      ).rejects.toThrow();
    });

    it('preserves a later paid current cycle when a historical expired cycle is fully refunded', async () => {
      const historyStart = new Date(at.getTime() - 40 * 86_400_000);
      await db.invoice.update({
        where: { id: invoiceId },
        data: {
          periodStart: historyStart,
          periodEnd: new Date(at.getTime() - 10 * 86_400_000),
        },
      });
      const history = { ...canonical, approvedAt: historyStart };
      await settlement.settlePagBankPayment(history);
      const renewal = await billing.getOrCreatePayableInvoice(userId);
      const payment = await payments.create({
        invoiceId: renewal.invoice.id,
        amount: '29.90',
        provider: PaymentProvider.PAGBANK,
        method: 'PIX',
        idempotencyKey: `a4-current-${randomUUID()}`,
      });
      const current = {
        ...canonical,
        externalReference: payment.externalReference,
        providerOrderId: `ORDE_${randomUUID()}`,
        providerPaymentId: `CHAR_${randomUUID()}`,
        approvedAt: new Date(),
      };
      await settlement.settlePagBankPayment(current);
      await settlement.settlePagBankPayment({
        ...history,
        status: 'CANCELED',
        amountSummary: {
          totalInCents: 2990,
          paidInCents: 2990,
          refundedInCents: 2990,
        },
      });
      await expect(
        new SubscriptionAccessService(
          db as unknown as PrismaService,
        ).requireAccess(userId),
      ).resolves.toMatchObject({ id: subscriptionId });
      expect(
        (await db.payment.findUniqueOrThrow({ where: { id: payment.id } }))
          .status,
      ).toBe('APPROVED');
    });

    it('does not undo an explicit cancellation when an old paid event is replayed', async () => {
      await settlement.settlePagBankPayment(canonical);
      await subscriptions.cancelSubscription(
        subscriptionId,
        'IMMEDIATE',
        new Date(),
      );
      const cancelled = await db.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
      });
      expect(await settlement.settlePagBankPayment(canonical)).toBe(
        'ALREADY_PROCESSED',
      );
      expect(
        await db.subscription.findUniqueOrThrow({
          where: { id: subscriptionId },
        }),
      ).toEqual(cancelled);
      expect(cancelled.status).toBe('CANCELED');
    });

    it('rolls back payment and invoice when activation fails, then recovers by retrying the original confirmation', async () => {
      const failure = jest
        .spyOn(subscriptions, 'activateForInvoiceInTransaction')
        .mockRejectedValueOnce(new Error('synthetic activation interruption'));
      await expect(settlement.settlePagBankPayment(canonical)).rejects.toThrow(
        'synthetic activation interruption',
      );
      expect(
        (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
          .status,
      ).toBe('CREATED');
      expect(
        (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
          .status,
      ).toBe('OPEN');
      expect(await db.auditLog.count({ where: { userId } })).toBe(0);
      expect(
        await db.outboxEvent.count({
          where: { payload: { path: ['userId'], equals: userId } },
        }),
      ).toBe(0);
      failure.mockRestore();
      expect(await settlement.settlePagBankPayment(canonical)).toBe('APPROVED');
    });

    it('ignores a stale pending notification after payment approval', async () => {
      await settlement.settlePagBankPayment(canonical);
      const before = await db.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
      });
      expect(
        await settlement.settlePagBankPayment({
          ...canonical,
          status: 'PENDING',
        }),
      ).toBe('IGNORED_STATUS');
      expect(
        await db.subscription.findUniqueOrThrow({
          where: { id: subscriptionId },
        }),
      ).toEqual(before);
    });

    it('accepts a verified PIX approval made before expiry but delivered after a local expiry', async () => {
      const expiration = new Date(at.getTime() - 60_000);
      await payments.updateStatus(paymentId, {
        status: 'PENDING',
        expiresAt: expiration.toISOString(),
      });
      await payments.updateStatus(paymentId, {
        status: 'EXPIRED',
        statusDetail: 'PIX expirado antes de nova cobrança',
        failedAt: at.toISOString(),
      });
      expect(
        await settlement.settlePagBankPayment({
          ...canonical,
          approvedAt: new Date(expiration.getTime() - 1000),
        }),
      ).toBe('APPROVED');
      expect(
        await db.payment.findUniqueOrThrow({ where: { id: paymentId } }),
      ).toMatchObject({ status: 'APPROVED', failedAt: null });
    });

    it('keeps arbitrary EXPIRED approvals blocked when approval is later than the QR validity', async () => {
      await payments.updateStatus(paymentId, {
        status: 'EXPIRED',
        statusDetail: 'PIX expirado antes de nova cobrança',
        expiresAt: new Date(at.getTime() - 1000).toISOString(),
      });
      await expect(settlement.settlePagBankPayment(canonical)).rejects.toThrow(
        'Transição de pagamento inválida',
      );
      expect(
        (await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } }))
          .status,
      ).toBe('OPEN');
    });

    it('does not overwrite a concurrently approved payment with a delayed status update', async () => {
      const realRead = payments.findById.bind(payments);
      jest.spyOn(payments, 'findById').mockImplementationOnce(async (id) => {
        const stale = await realRead(id);
        await db.payment.update({
          where: { id },
          data: { status: 'APPROVED' },
        });
        return stale;
      });
      await expect(
        payments.updateStatus(paymentId, { status: 'PENDING' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(
        (await db.payment.findUniqueOrThrow({ where: { id: paymentId } }))
          .status,
      ).toBe('APPROVED');
    });

    it('revalidates the specific activation cycle after a future renewal is refunded', async () => {
      await settlement.settlePagBankPayment(canonical);
      const renewal = await billing.getOrCreatePayableInvoice(userId);
      const renewalPayment = await payments.create({
        invoiceId: renewal.invoice.id,
        amount: '29.90',
        provider: PaymentProvider.PAGBANK,
        method: 'PIX',
        idempotencyKey: `a5-${randomUUID()}`,
      });
      const confirmation = {
        ...canonical,
        externalReference: renewalPayment.externalReference,
        providerOrderId: `ORDE_${randomUUID()}`,
        providerPaymentId: `CHAR_${randomUUID()}`,
      };
      await settlement.settlePagBankPayment(confirmation);
      const reference = {
        subscriptionId,
        invoiceId: renewal.invoice.id,
        paymentId: renewalPayment.id,
        cycleNumber: 2,
      };
      expect(
        await fundedActivationCycle(
          db as unknown as PrismaService,
          userId,
          reference,
        ),
      ).not.toBeNull();
      await settlement.settlePagBankPayment({
        ...confirmation,
        status: 'CANCELED',
        amountSummary: {
          totalInCents: 2990,
          paidInCents: 2990,
          refundedInCents: 2990,
        },
      });
      // Another valid current cycle must not make the refunded event eligible.
      expect(
        await fundedActivationCycle(
          db as unknown as PrismaService,
          userId,
          reference,
        ),
      ).toBeNull();
      expect(
        await fundedActivationCycle(db as unknown as PrismaService, userId, {
          subscriptionId,
          invoiceId,
          paymentId,
          cycleNumber: 1,
        }),
      ).toMatchObject({ currentAccess: true });
    });

    it('keeps a future paid cycle informational after the current cycle is refunded', async () => {
      await settlement.settlePagBankPayment(canonical);
      const renewal = await billing.getOrCreatePayableInvoice(userId);
      const payment = await payments.create({
        invoiceId: renewal.invoice.id,
        amount: '29.90',
        provider: PaymentProvider.PAGBANK,
        method: 'PIX',
        idempotencyKey: `a5-${randomUUID()}`,
      });
      await settlement.settlePagBankPayment({
        ...canonical,
        externalReference: payment.externalReference,
        providerOrderId: `ORDE_${randomUUID()}`,
        providerPaymentId: `CHAR_${randomUUID()}`,
      });
      await settlement.settlePagBankPayment({
        ...canonical,
        status: 'CANCELED',
        amountSummary: {
          totalInCents: 2990,
          paidInCents: 2990,
          refundedInCents: 2990,
        },
      });
      const reference = {
        subscriptionId,
        invoiceId: renewal.invoice.id,
        paymentId: payment.id,
        cycleNumber: 2,
      };
      expect(
        await fundedActivationCycle(
          db as unknown as PrismaService,
          userId,
          reference,
        ),
      ).toMatchObject({
        currentAccess: false,
        startsAt: renewal.invoice.periodStart,
      });
      await expect(
        new SubscriptionAccessService(
          db as unknown as PrismaService,
        ).requireAccess(userId),
      ).rejects.toThrow();
      await db.subscription.update({
        where: { id: subscriptionId },
        data: { status: 'CANCELED' },
      });
      expect(
        await fundedActivationCycle(
          db as unknown as PrismaService,
          userId,
          reference,
        ),
      ).toBeNull();
    });

    it('audits a timely old PIX paid in addition to a card without applying a second activation', async () => {
      const expiry = new Date(at.getTime() + 60_000);
      await payments.updateStatus(paymentId, {
        status: 'EXPIRED',
        statusDetail: 'PIX expirado antes de nova cobrança',
        expiresAt: expiry.toISOString(),
      });
      const card = await payments.create({
        invoiceId,
        amount: '29.90',
        provider: PaymentProvider.PAGBANK,
        method: 'CREDIT_CARD',
        idempotencyKey: `a5-card-${randomUUID()}`,
      });
      await settlement.settlePagBankPayment({
        ...canonical,
        externalReference: card.externalReference,
        providerOrderId: `ORDE_${randomUUID()}`,
        providerPaymentId: `CHAR_${randomUUID()}`,
      });
      const before = await db.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
      });
      await settlement.settlePagBankPayment(canonical);
      await settlement.settlePagBankPayment(canonical);
      expect(
        await db.payment.count({ where: { invoiceId, status: 'APPROVED' } }),
      ).toBe(2);
      expect(
        await db.auditLog.count({
          where: { userId, action: 'DUPLICATE_PAYMENT_REQUIRES_REFUND' },
        }),
      ).toBe(1);
      expect(
        (
          await db.subscription.findUniqueOrThrow({
            where: { id: subscriptionId },
          })
        ).version,
      ).toBe(before.version);
    });

    it('preserves the same contract and original start when a later cycle is paid exactly once', async () => {
      await settlement.settlePagBankPayment(canonical);
      const original = await db.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
      });
      await expect(
        billing.getOrCreateInitialInvoice(userId),
      ).rejects.toBeInstanceOf(ConflictException);
      const renewal = await billing.getOrCreatePayableInvoice(userId);
      expect(renewal.invoice.cycleNumber).toBe(2);
      const payment = await payments.create({
        invoiceId: renewal.invoice.id,
        amount: '29.90',
        provider: PaymentProvider.PAGBANK,
        method: 'PIX',
        idempotencyKey: `a4-renewal-${randomUUID()}`,
      });
      const confirmation = {
        ...canonical,
        externalReference: payment.externalReference,
        providerOrderId: `ORDE_${randomUUID()}`,
        providerPaymentId: `CHAR_${randomUUID()}`,
      };
      await settlement.settlePagBankPayment(confirmation);
      await settlement.settlePagBankPayment(confirmation);
      const renewed = await db.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
      });
      expect(renewed.planId).toBe(planId);
      expect(renewed.startedAt).toEqual(original.startedAt);
      expect(renewed.activationInvoiceId).toBe(invoiceId);
      expect(renewed.currentPeriodEnd).toEqual(renewal.invoice.periodEnd);
      expect(renewed.version).toBe(3);
      expect(await db.subscription.count({ where: { userId } })).toBe(1);
    });
  },
);
