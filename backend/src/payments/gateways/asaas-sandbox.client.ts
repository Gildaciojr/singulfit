const SANDBOX_URL = 'https://api-sandbox.asaas.com/v3';

export class AsaasSandboxError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly stage?: string,
    readonly providerCodes: string[] = [],
  ) {
    super(code);
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AsaasSandboxError('ASAAS_INVALID_RESPONSE');
  }
  return value as Record<string, unknown>;
}

function identifier(value: unknown, prefix: 'cus' | 'pay'): string {
  if (
    typeof value !== 'string' ||
    !new RegExp(`^${prefix}_[a-zA-Z0-9]+$`).test(value)
  ) {
    throw new AsaasSandboxError('ASAAS_INVALID_ID');
  }
  return value;
}

/** Sandbox only. Callers must persist the local attempt before creating a charge. */
export class AsaasSandboxClient {
  constructor(
    private readonly apiKey: string,
    private readonly transport: typeof fetch = fetch,
  ) {
    if (!apiKey.startsWith('$aact_hmlg_')) {
      throw new AsaasSandboxError('ASAAS_SANDBOX_KEY_REQUIRED');
    }
  }

  async createCustomer(input: { name: string; cpfCnpj: string }) {
    const result = await this.request('/customers', {
      ...input,
      notificationDisabled: true,
    });
    return identifier(result.id, 'cus');
  }

  async createPix(input: {
    customerId: string;
    reference: string;
    amountInCents: number;
    dueDate: string;
  }) {
    const customer = identifier(input.customerId, 'cus');
    if (
      !Number.isSafeInteger(input.amountInCents) ||
      input.amountInCents <= 0 ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(input.reference) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)
    ) {
      throw new AsaasSandboxError('ASAAS_INVALID_CHARGE_INPUT');
    }
    const charge = await this.request('/lean/payments', {
      customer,
      externalReference: input.reference,
      billingType: 'PIX',
      value: input.amountInCents / 100,
      dueDate: input.dueDate,
    });
    return identifier(charge.id, 'pay');
  }

  async getPix(chargeId: string) {
    const id = identifier(chargeId, 'pay');
    const qr = await this.request(`/payments/${id}/pixQrCode`);
    if (
      typeof qr.payload !== 'string' ||
      !qr.payload.startsWith('000201') ||
      typeof qr.encodedImage !== 'string' ||
      !qr.encodedImage ||
      typeof qr.expirationDate !== 'string' ||
      !qr.expirationDate
    ) {
      throw new AsaasSandboxError('ASAAS_INVALID_PIX_RESPONSE');
    }
    return {
      copyAndPaste: qr.payload,
      encodedImage: qr.encodedImage,
      expirationDate: qr.expirationDate,
    };
  }

  async getCharge(expected: {
    chargeId: string;
    customerId: string;
    reference: string;
    amountInCents: number;
  }) {
    const id = identifier(expected.chargeId, 'pay');
    const charge = await this.request(`/payments/${id}`);
    if (
      charge.id !== id ||
      charge.customer !== identifier(expected.customerId, 'cus') ||
      charge.externalReference !== expected.reference ||
      charge.billingType !== 'PIX' ||
      typeof charge.value !== 'number' ||
      charge.value !== expected.amountInCents / 100 ||
      charge.deleted === true ||
      typeof charge.status !== 'string'
    ) {
      throw new AsaasSandboxError('ASAAS_CHARGE_MISMATCH');
    }
    return {
      status: charge.status,
      received: charge.status === 'RECEIVED',
      paymentDate:
        typeof charge.paymentDate === 'string' ? charge.paymentDate : undefined,
    };
  }

  private async request(path: string, body?: object) {
    let response: Response;
    try {
      response = await this.transport(`${SANDBOX_URL}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          access_token: this.apiKey,
          'User-Agent': 'SingulFit-Sandbox',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AsaasSandboxError(
        body ? 'ASAAS_WRITE_OUTCOME_UNKNOWN' : 'ASAAS_UNAVAILABLE',
      );
    }
    if (!response.ok) {
      const stage = path.endsWith('/pixQrCode')
        ? 'PIX_QR'
        : path.startsWith('/payments/')
          ? 'CHARGE_LOOKUP'
          : path === '/customers'
            ? 'CUSTOMER_CREATE'
            : 'CHARGE_CREATE';
      const data = (await response.json().catch(() => null)) as {
        errors?: unknown;
      } | null;
      const providerCodes = Array.isArray(data?.errors)
        ? data.errors
            .slice(0, 4)
            .flatMap((entry: { code?: unknown } | null) =>
              typeof entry?.code === 'string' &&
              /^[a-z][a-z0-9_]{0,63}$/i.test(entry.code)
                ? [entry.code]
                : [],
            )
        : [];
      throw new AsaasSandboxError(
        'ASAAS_HTTP_ERROR',
        response.status,
        stage,
        providerCodes,
      );
    }
    try {
      return record(await response.json());
    } catch {
      throw new AsaasSandboxError(
        body ? 'ASAAS_WRITE_OUTCOME_UNKNOWN' : 'ASAAS_INVALID_RESPONSE',
      );
    }
  }
}
