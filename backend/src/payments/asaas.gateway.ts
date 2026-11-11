import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { CanonicalGatewayPayment } from './gateways/payment-gateway.interface';

export function asaasCents(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new BadGatewayException('ASAAS_INVALID_AMOUNT');
  const cents = new Prisma.Decimal(value).mul(100);
  if (
    !cents.isInteger() ||
    cents.isNegative() ||
    cents.greaterThan(Number.MAX_SAFE_INTEGER)
  )
    throw new BadGatewayException('ASAAS_INVALID_AMOUNT');
  return cents.toNumber();
}

export function asaasDate(value: unknown): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadGatewayException('ASAAS_PAYMENT_DATE_MISSING');
  const result = new Date(value + 'T00:00:00-03:00');
  if (
    !Number.isFinite(result.getTime()) ||
    result.toISOString().slice(0, 10) !== value ||
    result > new Date()
  )
    throw new BadGatewayException('ASAAS_INVALID_PAYMENT_DATE');
  return result;
}

export function asaasObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadGatewayException('ASAAS_INVALID_RESPONSE');
  return value as Record<string, unknown>;
}

function id(value: unknown, prefix: 'pay' | 'cus'): string {
  if (
    typeof value !== 'string' ||
    !new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(value)
  )
    throw new BadGatewayException('ASAAS_INVALID_ID');
  return value;
}

@Injectable()
export class AsaasGateway {
  constructor(private readonly config: ConfigService) {}

  assertAdmission(userId: string, phone: string): void {
    if (this.environment() === 'SANDBOX') return;
    const mode = this.config.get<string>('ASAAS_ROLLOUT_MODE') ?? 'OFF';
    if (
      mode === 'GLOBAL' &&
      this.config.get<string>('ASAAS_GLOBAL_AUTHORIZED') === 'true'
    )
      return;
    const ids = (this.config.get<string>('ASAAS_ALLOWED_USER_IDS') ?? '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    const phones = (this.config.get<string>('ASAAS_ALLOWED_PHONES') ?? '')
      .split(',')
      .map((v) => v.replace(/\D/g, ''))
      .filter(Boolean);
    let normalized = phone.replace(/\D/g, '');
    if (normalized.length === 10 || normalized.length === 11)
      normalized = '55' + normalized;
    if (
      mode === 'ALLOWLIST' &&
      (ids.includes(userId) || phones.includes(normalized))
    )
      return;
    throw new ServiceUnavailableException(
      'Novos pagamentos em preparação. Tente novamente após a liberação.',
    );
  }

  environment(): 'SANDBOX' | 'PRODUCTION' {
    const mode = this.config.get<string>('ASAAS_ENVIRONMENT');
    const key = this.config.get<string>('ASAAS_API_KEY') ?? '';
    if (
      mode === 'PRODUCTION' &&
      this.config.get<string>('ASAAS_PRODUCTION_ENABLED') === 'true' &&
      key.startsWith('$aact_prod_')
    )
      return mode;
    if (mode === 'SANDBOX' && key.startsWith('$aact_hmlg_')) {
      let database: URL;
      try {
        database = new URL(this.config.get<string>('DATABASE_URL') ?? '');
      } catch {
        throw new ServiceUnavailableException(
          'ASAAS_SANDBOX_DATABASE_REQUIRED',
        );
      }
      if (
        database.pathname === '/singulfit_asaas_sandbox' &&
        this.config.get<string>('NODE_ENV') !== 'production'
      )
        return mode;
    }
    throw new ServiceUnavailableException('ASAAS_CONFIGURATION_INVALID');
  }

  async request(path: string, body?: object): Promise<Record<string, unknown>> {
    const environment = this.environment();
    const origin =
      environment === 'PRODUCTION'
        ? 'https://api.asaas.com/v3'
        : 'https://api-sandbox.asaas.com/v3';
    let response: Response;
    try {
      response = await fetch(origin + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          access_token: this.config.get<string>('ASAAS_API_KEY')!,
          'User-Agent': 'SingulFit/1.0',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      throw new BadGatewayException(
        body ? 'ASAAS_WRITE_OUTCOME_UNKNOWN' : 'ASAAS_UNAVAILABLE',
      );
    }
    if (!response.ok)
      throw new BadGatewayException('ASAAS_HTTP_' + response.status);
    try {
      return asaasObject(await response.json());
    } catch {
      throw new BadGatewayException(
        body ? 'ASAAS_WRITE_OUTCOME_UNKNOWN' : 'ASAAS_INVALID_RESPONSE',
      );
    }
  }

  async customer(input: {
    name: string;
    email: string;
    cpfCnpj: string;
    reference: string;
  }) {
    const list = await this.request(
      '/customers?externalReference=' +
        encodeURIComponent(input.reference) +
        '&limit=2',
    );
    if (
      !Array.isArray(list.data) ||
      list.data.length > 1 ||
      list.hasMore === true
    )
      throw new BadGatewayException('ASAAS_CUSTOMER_AMBIGUOUS');
    if (list.data.length === 1) {
      const found = asaasObject(list.data[0]);
      if (
        found.externalReference !== input.reference ||
        String(found.cpfCnpj).replace(/\D/g, '') !== input.cpfCnpj ||
        found.deleted === true
      )
        throw new BadGatewayException('ASAAS_CUSTOMER_MISMATCH');
      return id(found.id, 'cus');
    }
    const created = await this.request('/customers', {
      name: input.name,
      email: input.email,
      cpfCnpj: input.cpfCnpj,
      externalReference: input.reference,
      notificationDisabled: true,
    });
    return id(created.id, 'cus');
  }

  async findCharge(reference: string): Promise<string | null> {
    const result = await this.request(
      '/payments?externalReference=' +
        encodeURIComponent(reference) +
        '&limit=2',
    );
    if (
      !Array.isArray(result.data) ||
      result.data.length > 1 ||
      result.hasMore === true
    )
      throw new BadGatewayException('ASAAS_CHARGE_AMBIGUOUS');
    if (!result.data.length) return null;
    const charge = asaasObject(result.data[0]);
    if (charge.externalReference !== reference || charge.billingType !== 'PIX')
      throw new BadGatewayException('ASAAS_CHARGE_MISMATCH');
    return id(charge.id, 'pay');
  }

  async createCharge(input: {
    customerId: string;
    reference: string;
    amountInCents: number;
    description: string;
  }) {
    const dueDate = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const created = await this.request('/payments', {
      customer: id(input.customerId, 'cus'),
      billingType: 'PIX',
      value: input.amountInCents / 100,
      dueDate,
      externalReference: input.reference,
      description: input.description,
    });
    return id(created.id, 'pay');
  }

  async qr(chargeId: string) {
    const qr = await this.request(
      '/payments/' + id(chargeId, 'pay') + '/pixQrCode',
    );
    if (
      typeof qr.payload !== 'string' ||
      !qr.payload.startsWith('000201') ||
      typeof qr.encodedImage !== 'string' ||
      !/^[A-Za-z0-9+/=]+$/.test(qr.encodedImage) ||
      qr.encodedImage.length > 1_000_000 ||
      typeof qr.expirationDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(qr.expirationDate)
    )
      throw new BadGatewayException('ASAAS_INVALID_QR');
    const expiresAt = new Date(qr.expirationDate.replace(' ', 'T') + '-03:00');
    if (!Number.isFinite(expiresAt.getTime()))
      throw new BadGatewayException('ASAAS_INVALID_QR_EXPIRY');
    return {
      qrCode: qr.payload,
      image: 'data:image/png;base64,' + qr.encodedImage,
      expiresAt,
    };
  }

  async reference(chargeId: string): Promise<string | null> {
    const charge = await this.request('/payments/' + id(chargeId, 'pay'));
    if (charge.id !== chargeId || charge.billingType !== 'PIX')
      throw new BadGatewayException('ASAAS_CHARGE_REFERENCE_MISSING');
    return typeof charge.externalReference === 'string' &&
      charge.externalReference
      ? charge.externalReference
      : null;
  }

  async canonical(expected: {
    chargeId: string;
    reference: string;
    customerId: string;
    amountInCents: number;
    approvedAt?: Date | null;
  }): Promise<CanonicalGatewayPayment> {
    const charge = await this.request(
      '/payments/' + id(expected.chargeId, 'pay'),
    );
    if (
      charge.id !== expected.chargeId ||
      charge.customer !== id(expected.customerId, 'cus') ||
      charge.externalReference !== expected.reference ||
      charge.billingType !== 'PIX' ||
      asaasCents(charge.value) !== expected.amountInCents
    )
      throw new BadGatewayException('ASAAS_CHARGE_MISMATCH');
    const refunds = charge.refunds ?? [];
    if (!Array.isArray(refunds))
      throw new BadGatewayException('ASAAS_INVALID_REFUNDS');
    let refunded = 0;
    for (const raw of refunds) {
      const refund = asaasObject(raw);
      if (!['DONE', 'PENDING', 'CANCELLED'].includes(String(refund.status)))
        throw new BadGatewayException('ASAAS_UNKNOWN_REFUND_STATUS');
      if (refund.status === 'DONE') refunded += asaasCents(refund.value);
    }
    if (!Number.isSafeInteger(refunded) || refunded > expected.amountInCents)
      throw new BadGatewayException('ASAAS_INVALID_REFUNDS');
    const paid =
      charge.status === 'RECEIVED' ||
      charge.status === 'REFUNDED' ||
      refunded > 0;
    if (charge.status === 'REFUNDED' && refunded !== expected.amountInCents)
      throw new BadGatewayException('ASAAS_REFUND_PROOF_MISSING');
    if (
      charge.deleted === true &&
      (paid || expected.approvedAt) &&
      refunded !== expected.amountInCents
    )
      throw new BadGatewayException(
        'ASAAS_PAID_CHARGE_DELETED_WITHOUT_REFUND_PROOF',
      );
    return {
      providerOrderId: expected.chargeId,
      providerPaymentId: expected.chargeId,
      externalReference: expected.reference,
      currency: 'BRL',
      amountInCents: expected.amountInCents,
      status: paid
        ? 'APPROVED'
        : charge.deleted === true
          ? 'CANCELED'
          : ['PENDING', 'OVERDUE', 'CONFIRMED'].includes(String(charge.status))
            ? 'PENDING'
            : 'UNKNOWN',
      statusDetail:
        typeof charge.status === 'string' ? charge.status : 'UNKNOWN',
      approvedAt: paid
        ? (expected.approvedAt ?? asaasDate(charge.paymentDate))
        : undefined,
      amountSummary: {
        totalInCents: expected.amountInCents,
        paidInCents: paid ? expected.amountInCents : 0,
        refundedInCents: refunded,
      },
    };
  }
}
