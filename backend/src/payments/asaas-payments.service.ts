import {
  BadGatewayException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import {
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { BillingService } from '../billing/billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { AsaasGateway } from './asaas.gateway';
import { PaymentsService } from './payments.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { CreatePixPaymentDto } from './dto/create-pix-payment.dto';
import { PixPaymentResponseDto } from './dto/pix-payment-response.dto';

function metadata(value: Prisma.JsonValue): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

@Injectable()
export class AsaasPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly payments: PaymentsService,
    private readonly gateway: AsaasGateway,
    private readonly settlement: PaymentSettlementService,
  ) {}

  async create(
    userId: string,
    input: CreatePixPaymentDto,
  ): Promise<PixPaymentResponseDto> {
    const environment = this.gateway.environment();
    const owner = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { phone: true },
    });
    this.gateway.assertAdmission(userId, owner.phone);
    let payment = await this.payments.findIdempotentForUser(
      userId,
      input.idempotencyKey,
      PaymentMethod.PIX,
      PaymentProvider.ASAAS,
    );
    let payer:
      | { name: string | null; email: string | null; cpf: string | null }
      | undefined;
    if (!payment) {
      const { invoice, subscription } = await (input.renewal === true
        ? this.billing.getOrCreatePayableInvoice(userId)
        : this.billing.getOrCreateInitialInvoice(userId));
      payer = subscription.user;
      if (
        !payer.name ||
        !payer.email ||
        !/^\d{11}$/.test(payer.cpf?.replace(/\D/g, '') ?? '')
      )
        throw new ConflictException(
          'Nome, email e CPF são obrigatórios para o Pix',
        );
      const outstanding = await this.payments.findCurrentByInvoiceId(
        invoice.id,
      );
      if (
        outstanding?.provider === PaymentProvider.ASAAS &&
        outstanding.providerPaymentId &&
        outstanding.expiresAt &&
        outstanding.expiresAt <= new Date()
      ) {
        const outstandingMeta = metadata(outstanding.metadata);
        if (
          outstandingMeta.asaasEnvironment !== environment ||
          typeof outstandingMeta.asaasCustomerId !== 'string'
        )
          throw new ConflictException('Cobrança anterior requer conciliação');
        const canonical = await this.gateway.canonical({
          chargeId: outstanding.providerPaymentId,
          customerId: outstandingMeta.asaasCustomerId,
          reference: outstanding.externalReference,
          amountInCents: outstanding.amount.mul(100).toNumber(),
          approvedAt: outstanding.approvedAt,
        });
        if (
          canonical.status !== 'PENDING' ||
          !['PENDING', 'OVERDUE'].includes(canonical.statusDetail ?? '')
        ) {
          await this.reconcile(outstanding.providerPaymentId);
          throw new ConflictException(
            'Pagamento atualizado. Consulte o pedido.',
          );
        }
        await this.reconcile(outstanding.providerPaymentId);
        const checked = await this.payments.findById(outstanding.id);
        if (checked.status === 'APPROVED' || checked.status === 'REFUNDED')
          throw new ConflictException(
            'Pagamento atualizado. Consulte o pedido.',
          );
        if (['PENDING', 'PROCESSING'].includes(checked.status))
          await this.payments.updateStatus(checked.id, {
            status: 'EXPIRED',
            statusDetail: 'ASAAS_PIX_EXPIRED',
            failedAt: new Date().toISOString(),
          });
      }
      payment = await this.payments.create({
        invoiceId: invoice.id,
        provider: PaymentProvider.ASAAS,
        method: PaymentMethod.PIX,
        amount: invoice.total.toFixed(2),
        currency: invoice.currency,
        idempotencyKey: input.idempotencyKey,
        metadata: { asaasEnvironment: environment },
      });
    }
    if (metadata(payment.metadata).asaasEnvironment !== environment)
      throw new ConflictException('Ambiente da cobrança divergente');
    if (payment.status === 'CREATED') {
      const claim = await this.prisma.payment.updateMany({
        where: { id: payment.id, status: 'CREATED' },
        data: { status: 'PROCESSING' },
      });
      if (!claim.count)
        throw new ConflictException(
          'Pix em processamento. Aguarde e consulte o pedido.',
        );
      payer ??= await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { name: true, email: true, cpf: true },
      });
      if (!payer.name || !payer.email || !payer.cpf)
        throw new ConflictException('Cadastro incompleto');
      const customerId = await this.gateway.customer({
        name: payer.name,
        email: payer.email,
        cpfCnpj: payer.cpf.replace(/\D/g, ''),
        reference: userId,
      });
      payment = await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          metadata: {
            ...metadata(payment.metadata),
            asaasCustomerId: customerId,
          },
        },
        include: {
          invoice: { include: { subscription: { include: { plan: true } } } },
        },
      });
      const chargeId = await this.gateway.createCharge({
        customerId,
        reference: payment.externalReference,
        amountInCents: payment.amount.mul(100).toNumber(),
        description:
          'Assinatura SingulFit ' + payment.invoice.subscription.plan.name,
      });
      await this.prisma.payment.updateMany({
        where: { id: payment.id, providerPaymentId: null },
        data: { providerOrderId: chargeId, providerPaymentId: chargeId },
      });
    } else if (payment.status === 'PROCESSING' && !payment.providerPaymentId) {
      // GET recovery only: never blindly repeat a POST after a timeout.
      const customerId = metadata(payment.metadata).asaasCustomerId;
      if (typeof customerId !== 'string')
        throw new ConflictException(
          'Pix pendente de conciliação. Não gere outra cobrança.',
        );
      const chargeId = await this.gateway.findCharge(payment.externalReference);
      if (!chargeId)
        throw new ConflictException(
          'Pix pendente de conciliação. Aguarde o suporte, sem gerar outra cobrança.',
        );
      await this.gateway.canonical({
        chargeId,
        customerId,
        reference: payment.externalReference,
        amountInCents: payment.amount.mul(100).toNumber(),
      });
      await this.prisma.payment.updateMany({
        where: { id: payment.id, providerPaymentId: null },
        data: { providerOrderId: chargeId, providerPaymentId: chargeId },
      });
    }
    payment = await this.payments.findById(payment.id);
    if (!payment.providerPaymentId)
      throw new ConflictException('Pix em processamento');
    if (
      payment.pixQrCode &&
      payment.pixTicketUrl &&
      payment.expiresAt &&
      ['PENDING', 'PROCESSING', 'APPROVED'].includes(payment.status)
    )
      return this.response(payment);
    if (!['PENDING', 'PROCESSING'].includes(payment.status))
      throw new ConflictException(
        'Consulte o status do pedido antes de gerar outro Pix',
      );
    const qr = await this.gateway.qr(payment.providerPaymentId);
    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: { in: ['PROCESSING', 'PENDING'] } },
      data: {
        status: 'PENDING',
        pixQrCode: qr.qrCode,
        pixTicketUrl: qr.image,
        expiresAt: qr.expiresAt,
      },
    });
    return this.response(await this.payments.findById(payment.id));
  }

  private response(payment: {
    id: string;
    invoiceId: string;
    provider: PaymentProvider;
    status: PaymentStatus;
    amount: Prisma.Decimal;
    currency: PixPaymentResponseDto['currency'];
    externalReference: string;
    providerPaymentId: string | null;
    pixQrCode: string | null;
    pixTicketUrl: string | null;
    expiresAt: Date | null;
  }): PixPaymentResponseDto {
    if (
      !payment.providerPaymentId ||
      !payment.pixQrCode ||
      !payment.pixTicketUrl ||
      !payment.expiresAt
    )
      throw new ConflictException('Pagamento atualizado. Consulte o pedido.');
    return {
      paymentId: payment.id,
      invoiceId: payment.invoiceId,
      provider: payment.provider,
      status: payment.status,
      amount: payment.amount.toFixed(2),
      currency: payment.currency,
      externalReference: payment.externalReference,
      providerPaymentId: payment.providerPaymentId,
      qrCode: payment.pixQrCode,
      qrCodeImageUrl: payment.pixTicketUrl,
      expiresAt: payment.expiresAt.toISOString(),
    };
  }

  async reconcile(chargeId: string, expectedEvent?: string) {
    const environment = this.gateway.environment();
    let payment = await this.prisma.payment.findFirst({
      where: { provider: 'ASAAS', providerPaymentId: chargeId },
    });
    if (!payment) {
      const reference = await this.gateway.reference(chargeId);
      if (!reference) return 'PAYMENT_NOT_FOUND' as const;
      payment = await this.prisma.payment.findFirst({
        where: { provider: 'ASAAS', externalReference: reference },
      });
    }
    if (!payment) return 'PAYMENT_NOT_FOUND' as const;
    const meta = metadata(payment.metadata);
    if (
      payment.method !== 'PIX' ||
      meta.asaasEnvironment !== environment ||
      typeof meta.asaasCustomerId !== 'string' ||
      (payment.providerPaymentId && payment.providerPaymentId !== chargeId)
    )
      throw new BadGatewayException('ASAAS_LOCAL_BINDING_MISMATCH');
    const canonical = await this.gateway.canonical({
      chargeId,
      customerId: meta.asaasCustomerId,
      reference: payment.externalReference,
      amountInCents: payment.amount.mul(100).toNumber(),
      approvedAt: payment.approvedAt,
    });
    if (
      (expectedEvent === 'PAYMENT_RECEIVED' &&
        canonical.status !== 'APPROVED') ||
      (expectedEvent === 'PAYMENT_REFUNDED' &&
        canonical.amountSummary?.refundedInCents !== canonical.amountInCents) ||
      (expectedEvent === 'PAYMENT_PARTIALLY_REFUNDED' &&
        !canonical.amountSummary?.refundedInCents)
    ) {
      throw new BadGatewayException('ASAAS_EVENT_NOT_YET_CANONICAL');
    }
    await this.prisma.payment.updateMany({
      where: { id: payment.id, providerPaymentId: null },
      data: { providerOrderId: chargeId, providerPaymentId: chargeId },
    });
    return this.settlement.settleAsaasPayment(canonical);
  }
}
