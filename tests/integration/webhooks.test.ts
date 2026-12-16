import crypto from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../backend/src/app';
import { prisma } from '../../backend/src/db';
import { assertLedgerBalanced, seedLedgerAccounts } from '../../backend/src/ledger/service';
import { createTransfer } from '../../backend/src/payments/service';
import { processWebhook } from '../../backend/src/providers/webhooks';
import { env } from '../../backend/src/config';
import { createBeneficiary, createUser, resetClock } from '../helpers/fixtures';

beforeAll(async () => {
  await seedLedgerAccounts();
  await createApp();
});

async function settledPayment() {
  await resetClock();
  const payer = await createUser({ balance: 50_000n });
  const beneficiary = await createBeneficiary({ userId: payer.id, name: 'Webhook payee', accountNumber: '9998887777' });
  const payment = await createTransfer({
    payerId: payer.id,
    beneficiaryId: beneficiary.id,
    amount: 30_000n,
    pinVerified: true,
    channel: 'MOCK',
  });
  expect(payment.status).toBe('SUCCESS');
  return payment;
}

describe('webhook idempotency', () => {
  it('processes a provider event exactly once across ten replays', async () => {
    const payment = await settledPayment();
    const payload = {
      id: `evt-replay-${payment.reference}`,
      event: 'charge.success',
      data: { reference: payment.reference, status: 'success', amount: Number(payment.total) },
    };

    const results = [];
    for (let i = 0; i < 10; i += 1) results.push(await processWebhook('MOCK', payload, true));

    expect(results[0]).toMatchObject({ duplicate: false, processed: true, paymentId: payment.id });
    expect(results.slice(1).every((result) => result.duplicate && !result.processed)).toBe(true);
    expect(await prisma.webhookEvent.count({ where: { eventId: payload.id } })).toBe(1);
    expect(await prisma.providerTransaction.count({ where: { paymentId: payment.id } })).toBe(1);
    expect(await prisma.ledgerTransaction.count({ where: { paymentId: payment.id } })).toBe(3);
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('deduplicates signed HTTP webhooks and rejects invalid signatures', async () => {
    const payment = await settledPayment();
    const app = await createApp();
    const raw = JSON.stringify({
      id: `evt-http-${payment.reference}`,
      event: 'charge.success',
      data: { reference: payment.reference, status: 'success', amount: Number(payment.total) },
    });
    const signature = crypto.createHmac('sha512', env.WEBHOOK_SECRET_PAYSTACK).update(raw).digest('hex');

    const responses = [];
    for (let i = 0; i < 10; i += 1) {
      responses.push(
        await request(app)
          .post('/api/webhooks/paystack')
          .set('Content-Type', 'application/json')
          .set('x-paystack-signature', signature)
          .send(raw),
      );
    }

    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(responses[0].body.data).toMatchObject({ processed: true, duplicate: false });
    expect(responses.slice(1).every((response) => response.body.data.duplicate === true)).toBe(true);
    expect(await prisma.ledgerTransaction.count({ where: { paymentId: payment.id } })).toBe(3);

    const invalid = await request(app)
      .post('/api/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', 'bad-signature')
      .send(raw);
    expect(invalid.status).toBe(401);
  });

  it('does not let an invalid signature poison the event ID for the legitimate delivery', async () => {
    const payment = await settledPayment();
    const app = await createApp();
    const raw = JSON.stringify({
      id: `evt-poison-${payment.reference}`,
      event: 'charge.success',
      data: { reference: payment.reference, status: 'success', amount: Number(payment.total) },
    });
    const signature = crypto.createHmac('sha512', env.WEBHOOK_SECRET_PAYSTACK).update(raw).digest('hex');

    const invalid = await request(app)
      .post('/api/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', 'bad-signature')
      .send(raw);
    expect(invalid.status).toBe(401);
    // Nothing was stored for the invalid attempt.
    expect(await prisma.webhookEvent.count({ where: { eventId: `evt-poison-${payment.reference}` } })).toBe(0);

    const legitimate = await request(app)
      .post('/api/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', signature)
      .send(raw);
    expect(legitimate.status).toBe(200);
    expect(legitimate.body.data).toMatchObject({ processed: true, duplicate: false, paymentId: payment.id });
    expect(await prisma.webhookEvent.count({ where: { eventId: `evt-poison-${payment.reference}` } })).toBe(1);
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });
});
