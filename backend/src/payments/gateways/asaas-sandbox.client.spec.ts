import { AsaasSandboxClient } from './asaas-sandbox.client';

const expected = {
  chargeId: 'pay_test',
  customerId: 'cus_test',
  reference: 'test-order',
  amountInCents: 1000,
};
const canonical = {
  id: expected.chargeId,
  customer: expected.customerId,
  externalReference: expected.reference,
  billingType: 'PIX',
  value: 10,
  status: 'RECEIVED',
};

describe('Asaas Sandbox Pix', () => {
  it('rejects a production credential before performing I/O', () => {
    const transport = jest.fn();
    expect(
      () => new AsaasSandboxClient('$aact_prod_fixture', transport),
    ).toThrow('ASAAS_SANDBOX_KEY_REQUIRED');
    expect(transport).not.toHaveBeenCalled();
  });

  it('creates a Pix with the local reference and never follows a redirect', async () => {
    const transport = jest
      .fn()
      .mockResolvedValue(Response.json({ id: 'pay_test' }));
    const api = new AsaasSandboxClient('$aact_hmlg_fixture', transport);
    await expect(
      api.createPix({ ...expected, dueDate: '2026-11-06' }),
    ).resolves.toBe('pay_test');
    expect(transport).toHaveBeenCalledWith(
      'https://api-sandbox.asaas.com/v3/lean/payments',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        body: JSON.stringify({
          customer: 'cus_test',
          externalReference: 'test-order',
          billingType: 'PIX',
          value: 10,
          dueDate: '2026-11-06',
        }),
      }),
    );
  });

  it('does not replay a creation after an inconclusive timeout', async () => {
    const transport = jest.fn().mockRejectedValue(new Error('timed out'));
    const api = new AsaasSandboxClient('$aact_hmlg_fixture', transport);
    await expect(
      api.createPix({ ...expected, dueDate: '2026-11-06' }),
    ).rejects.toThrow('ASAAS_WRITE_OUTCOME_UNKNOWN');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each(['PENDING', 'CONFIRMED', 'REFUNDED', 'RECEIVED'])(
    'reports receipt only for a matching charge with status %s',
    async (status) => {
      const api = new AsaasSandboxClient(
        '$aact_hmlg_fixture',
        jest.fn().mockResolvedValue(Response.json({ ...canonical, status })),
      );
      await expect(api.getCharge(expected)).resolves.toEqual({
        status,
        received: status === 'RECEIVED',
      });
    },
  );

  it.each([
    { id: 'pay_other' },
    { customer: 'cus_other' },
    { externalReference: 'other-order' },
    { value: 9.99 },
    { billingType: 'RECEIVED_IN_CASH' },
    { deleted: true },
  ])(
    'rejects a charge that does not match the Pix fixture: %j',
    async (change) => {
      const api = new AsaasSandboxClient(
        '$aact_hmlg_fixture',
        jest.fn().mockResolvedValue(Response.json({ ...canonical, ...change })),
      );
      await expect(api.getCharge(expected)).rejects.toThrow(
        'ASAAS_CHARGE_MISMATCH',
      );
    },
  );
});
