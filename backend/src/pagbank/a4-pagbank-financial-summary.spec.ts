import { ConfigService } from '@nestjs/config';
import { PagBankGateway } from './pagbank.gateway';

describe('A4 PagBank canonical refund evidence (synthetic HTTP only)', () => {
  const charge = {
    id: 'CHAR_TEST',
    reference_id: 'pay_reference',
    status: 'PAID',
    paid_at: '2026-10-23T12:00:00Z',
    amount: { value: 2990, currency: 'BRL' },
  };
  function subject(summary: unknown, status = 'PAID', charges?: unknown[]) {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'ORDE_TEST',
          reference_id: 'pay_reference',
          charges: charges ?? [
            { ...charge, status, amount: { ...charge.amount, summary } },
          ],
        }),
        { status: 200 },
      ),
    );
    const config = new ConfigService({
      PAGBANK_API_URL: 'https://sandbox.api.pagseguro.com',
      PAGBANK_TOKEN: 'synthetic-only-token',
    });
    return { gateway: new PagBankGateway(config), fetchMock };
  }
  afterEach(() => jest.restoreAllMocks());
  it.each([
    ['PAID', 500, 'APPROVED'],
    ['CANCELED', 2990, 'CANCELED'],
  ])(
    'preserves the amount evidence for %s with refunded=%s',
    async (status, refunded, expected) => {
      const { gateway } = subject(
        { total: 2990, paid: 2990, refunded },
        String(status),
      );
      await expect(gateway.getPayment('ORDE_TEST')).resolves.toMatchObject({
        status: expected,
        amountSummary: {
          totalInCents: 2990,
          paidInCents: 2990,
          refundedInCents: refunded,
        },
      });
    },
  );
  it.each([
    null,
    { total: 2990, paid: 2990, refunded: -1 },
    { total: 2990, paid: 2990, refunded: 3000 },
    { total: 2990, paid: 2990, refunded: 0.5 },
    { total: 2990, paid: 3000, refunded: 1 },
    { total: 1, paid: 1, refunded: 1 },
    { total: 2990, paid: 2990, refunded: '2990' },
  ])('rejects malformed or contradictory summary %j', async (summary) => {
    await expect(
      subject(summary).gateway.getPayment('ORDE_TEST'),
    ).rejects.toThrow('Resumo financeiro inválido');
  });
  it('does not select another charge when the requested charge is absent', async () => {
    await expect(
      subject(undefined).gateway.getPayment('CHAR_OTHER'),
    ).rejects.toThrow('não retornou a cobrança consultada');
  });
  it('rejects an ambiguous order with several charges instead of assuming the first one', async () => {
    await expect(
      subject(undefined, 'PAID', [
        charge,
        { ...charge, id: 'CHAR_OTHER' },
      ]).gateway.getPayment('ORDE_TEST'),
    ).rejects.toThrow('não retornou a cobrança consultada');
  });
  it('selects the known local charge even when it is not the first charge in an order', async () => {
    const { gateway } = subject(undefined, 'PAID', [
      { ...charge, id: 'CHAR_OTHER', status: 'DECLINED' },
      charge,
    ]);
    await expect(
      gateway.getPayment('ORDE_TEST', 'CHAR_TEST'),
    ).resolves.toMatchObject({
      providerPaymentId: 'CHAR_TEST',
      status: 'APPROVED',
    });
  });
  it('never substitutes another paid charge for a missing local charge', async () => {
    await expect(
      subject(undefined).gateway.getPayment('ORDE_TEST', 'CHAR_MISSING'),
    ).rejects.toThrow('PAGBANK_CHARGE_AMBIGUOUS_OR_MISSING');
  });
});
