import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import {
  AsaasSandboxClient,
  AsaasSandboxError,
} from '../../src/payments/gateways/asaas-sandbox.client';

async function main() {
  const key = process.env.ASAAS_SANDBOX_API_KEY;
  if (!key) throw new AsaasSandboxError('ASAAS_SANDBOX_KEY_MISSING');
  const asaas = new AsaasSandboxClient(key);
  const [action, requestedCustomerId, referenceOrCharge, chargeReference] =
    process.argv.slice(2);
  const amountInCents = 1000;
  let customerId = requestedCustomerId;

  const smoke = action === 'smoke' && !customerId;
  if (smoke || (action === 'fixture' && !customerId)) {
    // Fictitious identifier published by Asaas for Sandbox simulations.
    const id = await asaas.createCustomer({
      name: 'SingulFit Cliente Teste',
      cpfCnpj: '99991111140',
    });
    console.log({ customerId: id });
    if (!smoke) return;
    customerId = id;
  }

  if ((smoke || action === 'create') && customerId && !referenceOrCharge) {
    const reference = `singulfit-test-${randomUUID()}`;
    const dueDate = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    // Print the reference before the POST so an ambiguous timeout can be reconciled.
    console.log({ reference });
    const chargeId = await asaas.createPix({
      customerId,
      reference,
      amountInCents,
      dueDate,
    });
    console.log({ chargeId });
    const qr = await asaas.getPix(chargeId);
    const charge = await asaas.getCharge({
      chargeId,
      customerId,
      reference,
      amountInCents,
    });
    console.log({
      qrAvailable: true,
      expirationDate: qr.expirationDate,
      ...charge,
    });
    if (smoke) {
      const terminal = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        await terminal.question(
          'Abra a cobrança de R$ 10,00 no painel Sandbox, simule o pagamento e pressione Enter. ',
        );
      } finally {
        terminal.close();
      }
      const confirmed = await asaas.getCharge({
        chargeId,
        customerId,
        reference,
        amountInCents,
      });
      console.log(confirmed);
      if (!confirmed.received) process.exitCode = 2;
    }
    return;
  }

  if (
    (action === 'check' || action === 'inspect') &&
    customerId &&
    referenceOrCharge &&
    chargeReference
  ) {
    const charge = await asaas.getCharge({
      customerId,
      chargeId: referenceOrCharge,
      reference: chargeReference,
      amountInCents,
    });
    console.log(charge);
    if (action === 'inspect') {
      if (!charge.received) {
        const qr = await asaas.getPix(referenceOrCharge);
        console.log({ qrAvailable: true, expirationDate: qr.expirationDate });
      }
      return;
    }
    if (!charge.received) process.exitCode = 2;
    return;
  }

  throw new AsaasSandboxError(
    'USAGE: smoke | fixture | create <cus_id> | inspect/check <cus_id> <pay_id> <reference>',
  );
}

void main().catch((error: unknown) => {
  if (error instanceof AsaasSandboxError) {
    console.error(
      error.code,
      error.stage ?? '',
      error.status ?? '',
      ...error.providerCodes,
    );
  } else {
    console.error('ASAAS_SANDBOX_CHECK_FAILED');
  }
  process.exitCode = 1;
});
