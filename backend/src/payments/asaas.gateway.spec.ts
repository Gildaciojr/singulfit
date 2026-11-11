import { ConfigService } from '@nestjs/config';
import { AsaasGateway, asaasCents, asaasDate } from './asaas.gateway';

describe('Asaas canonical Pix and environment fences', () => {
  const expected = {
    chargeId: 'pay_test',
    reference: 'local-order',
    customerId: 'cus_test',
    amountInCents: 2990,
  };
  const charge = {
    id: 'pay_test',
    externalReference: 'local-order',
    customer: 'cus_test',
    value: 29.9,
    billingType: 'PIX',
    status: 'RECEIVED',
    paymentDate: '2026-01-01',
  };
  let transport: jest.SpyInstance;
  const gateway = () =>
    new AsaasGateway(
      new ConfigService({
        ASAAS_ENVIRONMENT: 'SANDBOX',
        ASAAS_API_KEY: '$aact_hmlg_synthetic',
        DATABASE_URL: 'postgresql://test@127.0.0.1/singulfit_asaas_sandbox',
        NODE_ENV: 'test',
      }),
    );
  beforeEach(() => {
    transport = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => jest.restoreAllMocks());
  it('allows only the selected production pilot until global authorization is explicit', () => {
    const base = {
      ASAAS_ENVIRONMENT: 'PRODUCTION',
      ASAAS_API_KEY: '$aact_prod_fixture',
      ASAAS_PRODUCTION_ENABLED: 'true',
    };
    expect(() =>
      new AsaasGateway(new ConfigService(base)).assertAdmission(
        'buyer',
        '11900000000',
      ),
    ).toThrow();
    const pilot = new AsaasGateway(
      new ConfigService({
        ...base,
        ASAAS_ROLLOUT_MODE: 'ALLOWLIST',
        ASAAS_ALLOWED_PHONES: '5511900000000',
      }),
    );
    expect(() =>
      pilot.assertAdmission('buyer', '(11) 90000-0000'),
    ).not.toThrow();
    expect(() => pilot.assertAdmission('other', '11900000001')).toThrow();
    expect(() =>
      new AsaasGateway(
        new ConfigService({ ...base, ASAAS_ROLLOUT_MODE: 'GLOBAL' }),
      ).assertAdmission('other', '11900000001'),
    ).toThrow();
    expect(() =>
      new AsaasGateway(
        new ConfigService({
          ...base,
          ASAAS_ROLLOUT_MODE: 'GLOBAL',
          ASAAS_GLOBAL_AUTHORIZED: 'true',
        }),
      ).assertAdmission('other', '11900000001'),
    ).not.toThrow();
  });
  it.each([NaN, Infinity, -1, 0.001, '29.90'])(
    'rejects invalid amounts %s',
    (value) => {
      expect(() => asaasCents(value)).toThrow('ASAAS_INVALID_AMOUNT');
    },
  );
  it.each(['2026-02-30', '2026-13-01', 'not-a-date'])(
    'rejects invalid payment dates %s',
    (value) => {
      expect(() => asaasDate(value)).toThrow();
    },
  );
  it.each([
    {
      ASAAS_ENVIRONMENT: 'PRODUCTION',
      ASAAS_API_KEY: '$aact_hmlg_test',
      ASAAS_PRODUCTION_ENABLED: 'true',
    },
    { ASAAS_ENVIRONMENT: 'PRODUCTION', ASAAS_API_KEY: '$aact_prod_test' },
    {
      ASAAS_ENVIRONMENT: 'SANDBOX',
      ASAAS_API_KEY: '$aact_hmlg_test',
      DATABASE_URL: 'postgresql://test@localhost/singulfit',
    },
  ])('rejects mixed environments before network access', async (config) => {
    await expect(
      new AsaasGateway(new ConfigService(config)).request('/customers'),
    ).rejects.toThrow('ASAAS_CONFIGURATION_INVALID');
    expect(transport).not.toHaveBeenCalled();
  });
  it('uses only the fixed production endpoint with its separate explicit gate', async () => {
    transport.mockResolvedValue(Response.json({ data: [] }));
    await new AsaasGateway(
      new ConfigService({
        ASAAS_ENVIRONMENT: 'PRODUCTION',
        ASAAS_API_KEY: '$aact_prod_test',
        ASAAS_PRODUCTION_ENABLED: 'true',
      }),
    ).request('/customers');
    expect(transport).toHaveBeenCalledWith(
      'https://api.asaas.com/v3/customers',
      expect.objectContaining({ redirect: 'error' }),
    );
  });
  it.each([
    { customer: 'cus_other' },
    { value: 29.89 },
    { id: 'pay_other' },
    { externalReference: 'other' },
    { billingType: 'RECEIVED_IN_CASH' },
  ])('rejects a divergent charge %j', async (change) => {
    transport.mockResolvedValue(Response.json({ ...charge, ...change }));
    await expect(gateway().canonical(expected)).rejects.toThrow(
      'ASAAS_CHARGE_MISMATCH',
    );
  });
  it('sums all completed refunds and excludes pending and cancelled amounts', async () => {
    transport.mockResolvedValue(
      Response.json({
        ...charge,
        refunds: [
          { status: 'DONE', value: 1.01 },
          { status: 'PENDING', value: 10 },
          { status: 'DONE', value: 2.02 },
          { status: 'CANCELLED', value: 10 },
        ],
      }),
    );
    expect((await gateway().canonical(expected)).amountSummary).toEqual({
      totalInCents: 2990,
      paidInCents: 2990,
      refundedInCents: 303,
    });
  });
  it('rejects a full refund without completed financial evidence', async () => {
    transport.mockResolvedValue(
      Response.json({
        ...charge,
        status: 'REFUNDED',
        refunds: [{ status: 'PENDING', value: 29.9 }],
      }),
    );
    await expect(gateway().canonical(expected)).rejects.toThrow(
      'ASAAS_REFUND_PROOF_MISSING',
    );
  });
  it('honors a completed full refund even when the provider also marked the charge deleted', async () => {
    transport.mockResolvedValue(
      Response.json({
        ...charge,
        deleted: true,
        status: 'REFUNDED',
        refunds: [{ status: 'DONE', value: 29.9 }],
      }),
    );
    expect(
      (await gateway().canonical(expected)).amountSummary?.refundedInCents,
    ).toBe(2990);
  });
  it('does not retry an inconclusive remote creation or expose its raw error', async () => {
    transport.mockRejectedValue(new Error('request contained a secret'));
    await expect(gateway().request('/payments', { value: 10 })).rejects.toThrow(
      'ASAAS_WRITE_OUTCOME_UNKNOWN',
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
