import {
  BadGatewayException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { BillingService } from '../billing/billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from './payments.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { AsaasSandboxClient } from './gateways/asaas-sandbox.client';
import { CreatePixPaymentDto } from './dto/create-pix-payment.dto';

@Injectable()
export class AsaasSandboxPaymentsService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly payments: PaymentsService,
    private readonly settlement: PaymentSettlementService,
  ) {}

  private client() {
    // Sandbox payments must never activate real customer accounts.
    const database = this.config.get<string>('DATABASE_URL') ?? '';
    let target: URL;
    try {
      target = new URL(database);
    } catch {
      throw new ServiceUnavailableException('Asaas Sandbox sem banco isolado');
    }
    if (
      this.config.get<string>('ASAAS_SANDBOX_ENABLED') !== 'true' ||
      !['localhost', '127.0.0.1'].includes(target.hostname) ||
      target.pathname !== '/singulfit_asaas_sandbox' ||
      this.config.get<string>('NODE_ENV') === 'production'
    )
      throw new ServiceUnavailableException(
        'Asaas Sandbox desabilitado ou banco não isolado',
      );
    return new AsaasSandboxClient(
      this.config.get<string>('ASAAS_SANDBOX_API_KEY') ?? '',
    );
  }

  async create(userId: string, input: CreatePixPaymentDto) {
    const api = this.client();
    let payment = await this.payments.findIdempotentForUser(
      userId,
      input.idempotencyKey,
      PaymentMethod.PIX,
      PaymentProvider.ASAAS,
    );
    if (!payment) {
      const { invoice, subscription } = await (input.renewal
        ? this.billing.getOrCreatePayableInvoice(userId)
        : this.billing.getOrCreateInitialInvoice(userId));
      if (!subscription.user.name || !subscription.user.cpf) {
        throw new ConflictException('Nome e CPF de teste são obrigatórios');
      }
      payment = await this.payments.create({
        invoiceId: invoice.id,
        provider: PaymentProvider.ASAAS,
        method: PaymentMethod.PIX,
        amount: invoice.total.toFixed(2),
        currency: invoice.currency,
        idempotencyKey: input.idempotencyKey,
      });
    }
    if (payment.status === PaymentStatus.CREATED) {
      const claim = await this.prisma.payment.updateMany({
        where: { id: payment.id, status: PaymentStatus.CREATED },
        data: { status: PaymentStatus.PROCESSING },
      });
      if (!claim.count)
        throw new ConflictException('Cobrança em processamento');
      // Persisted PROCESSING reservation survives timeout/crash. Never blindly
      // replay a remote POST: an operator must reconcile an unknown outcome.
      const customer = await api.createCustomer({
        name:
          payment.invoice.subscription.userId === userId
            ? 'SingulFit Cliente Teste'
            : '',
        cpfCnpj: '99991111140',
      });
      const dueDate = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      const chargeId = await api.createPix({
        customerId: customer,
        reference: payment.externalReference,
        amountInCents: payment.amount.mul(100).toNumber(),
        dueDate,
      });
      payment = await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          providerOrderId: chargeId,
          providerPaymentId: chargeId,
          metadata: { asaasSandboxCustomerId: customer },
        },
        include: {
          invoice: { include: { subscription: { include: { plan: true } } } },
        },
      });
    }
    if (!payment.providerPaymentId) {
      throw new ConflictException(
        'Resultado da criação pendente de conciliação. Não gere outro Pix.',
      );
    }
    if (
      ![PaymentStatus.PROCESSING, PaymentStatus.PENDING].includes(
        payment.status as 'PROCESSING' | 'PENDING',
      )
    ) {
      return {
        paymentId: payment.id,
        invoiceId: payment.invoiceId,
        status: payment.status,
      };
    }
    const qr = await api.getPix(payment.providerPaymentId);
    // Local expiry follows the provider's QR validity, not PagBank's 30-minute rule.
    const expiresAt = new Date(qr.expirationDate.replace(' ', 'T') + '-03:00');
    if (!Number.isFinite(expiresAt.getTime()))
      throw new BadGatewayException('Validade Pix inválida');
    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: { in: ['PROCESSING', 'PENDING'] } },
      data: {
        status: 'PENDING',
        pixQrCode: qr.copyAndPaste,
        pixQrCodeBase64: qr.encodedImage,
        expiresAt,
      },
    });
    return {
      paymentId: payment.id,
      invoiceId: payment.invoiceId,
      provider: PaymentProvider.ASAAS,
      qrCode: qr.copyAndPaste,
      qrCodeImageUrl: 'data:image/png;base64,' + qr.encodedImage,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async reconcile(chargeId: string) {
    const api = this.client();
    const payment = await this.prisma.payment.findFirst({
      where: {
        provider: PaymentProvider.ASAAS,
        method: PaymentMethod.PIX,
        providerPaymentId: chargeId,
        providerOrderId: chargeId,
      },
    });
    if (!payment)
      throw new ConflictException('Cobrança não pertence ao Sandbox local');
    const metadata = payment.metadata as Prisma.JsonObject | null;
    const customer = metadata?.asaasSandboxCustomerId;
    if (typeof customer !== 'string')
      throw new BadGatewayException('Vínculo do cliente ausente');
    const canonical = await api.getCharge({
      chargeId,
      customerId: customer,
      reference: payment.externalReference,
      amountInCents: payment.amount.mul(100).toNumber(),
    });
    if (!canonical.received) {
      // Refund lifecycle needs separate implementation before production.
      if (
        ['REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS'].includes(
          canonical.status,
        )
      ) {
        throw new ConflictException(
          'Estorno Asaas requer conciliação; piloto de produção bloqueado',
        );
      }
      return { outcome: 'IGNORED_STATUS', status: canonical.status };
    }
    if (
      !canonical.paymentDate ||
      !/^\d{4}-\d{2}-\d{2}$/.test(canonical.paymentDate)
    ) {
      throw new BadGatewayException('Recebimento sem data canônica');
    }
    // Asaas supplies the payment's calendar date; interpret it in Brasília.
    const approvedAt = new Date(canonical.paymentDate + 'T00:00:00-03:00');
    if (!Number.isFinite(approvedAt.getTime()) || approvedAt > new Date()) {
      throw new BadGatewayException('Data canônica inválida');
    }
    return {
      outcome: await this.settlement.settleAsaasPayment({
        providerOrderId: chargeId,
        providerPaymentId: chargeId,
        externalReference: payment.externalReference,
        status: 'APPROVED',
        currency: 'BRL',
        amountInCents: payment.amount.mul(100).toNumber(),
        approvedAt,
      }),
    };
  }
}
