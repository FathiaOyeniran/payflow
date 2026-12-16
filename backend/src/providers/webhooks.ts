import crypto from 'node:crypto';
import type { Provider } from '@prisma/client';
import { prisma } from '../db';
import { env } from '../config';
import { clock } from '../clock';
import { unauthorized } from '../errors';
import { getOrCreateWallet, handleProviderFailure, settlePayment } from '../payments/service';
import { reserveFunds } from '../ledger/service';
import { logExecution } from '../notifications/service';

interface NormalizedEvent {
  eventId: string;
  eventType: string;
  reference?: string;
  status: 'SUCCESS' | 'FAILED' | 'UNKNOWN';
  amountMinor?: bigint;
  raw: Record<string, unknown>;
}

function hmac(body: string, secret: string, algorithm: 'sha512' | 'sha256'): string {
  return crypto.createHmac(algorithm, secret).update(body).digest('hex');
}

export function verifyWebhookSignature(provider: Provider, rawBody: string, headers: Record<string, unknown>): boolean {
  const header = (name: string) => String(headers[name] ?? headers[name.toLowerCase()] ?? '');
  if (provider === 'PAYSTACK') {
    const expected = hmac(rawBody, env.WEBHOOK_SECRET_PAYSTACK, 'sha512');
    return timingSafeEqual(expected, header('x-paystack-signature'));
  }
  if (provider === 'FLUTTERWAVE') {
    const secretHash = crypto.createHash('sha256').update(env.WEBHOOK_SECRET_FLUTTERWAVE).digest('hex');
    const bodyHash = hmac(rawBody, env.WEBHOOK_SECRET_FLUTTERWAVE, 'sha256');
    return timingSafeEqual(secretHash, header('verification-hash')) || timingSafeEqual(bodyHash, header('x-flutterwave-signature'));
  }
  // Mock provider webhooks are signed with the shared dev secret.
  return timingSafeEqual(hmac(rawBody, env.WEBHOOK_SECRET_PAYSTACK, 'sha256'), header('x-mock-signature'));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function normalize(provider: Provider, payload: Record<string, unknown>): NormalizedEvent {
  const data = (payload.data ?? payload) as Record<string, unknown>;
  const eventId = String(payload.id ?? data.id ?? crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
  const eventType = String(payload.event ?? payload.eventType ?? 'unknown');
  const reference = String(data.reference ?? data.txRef ?? data.transaction_reference ?? '');
  let amountMinor: bigint | undefined;
  if (data.amount !== undefined) {
    const numeric = Number(data.amount);
    amountMinor = provider === 'FLUTTERWAVE' ? BigInt(Math.round(numeric * 100)) : BigInt(Math.round(numeric));
  }
  const rawStatus = String(data.status ?? '').toLowerCase();
  const status = ['success', 'successful', 'paid', 'completed'].includes(rawStatus)
    ? 'SUCCESS'
    : ['failed', 'reversed', 'cancelled'].includes(rawStatus)
      ? 'FAILED'
      : 'UNKNOWN';
  return { eventId, eventType, reference: reference || undefined, status, amountMinor, raw: payload };
}

export interface WebhookResult {
  duplicate: boolean;
  processed: boolean;
  reason?: string;
  paymentId?: string;
}

/** Stores and processes a provider event exactly once. */
export async function processWebhook(provider: Provider, payload: Record<string, unknown>, signatureValid: boolean): Promise<WebhookResult> {
  // Reject before storing anything: an invalid-signature event must not
  // claim the event ID, or it would poison deduplication and block the
  // legitimate correctly-signed delivery of the same event.
  if (!signatureValid) throw unauthorized('Invalid webhook signature');
  const event = normalize(provider, payload);
  let stored;
  try {
    stored = await prisma.webhookEvent.create({
      data: {
        provider,
        eventId: event.eventId,
        eventType: event.eventType,
        reference: event.reference ?? null,
        payload: event.raw as never,
        signatureValid,
      },
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') {
      return { duplicate: true, processed: false, reason: 'EVENT_ALREADY_RECEIVED' };
    }
    throw error;
  }

  const payment = event.reference
    ? await prisma.payment.findFirst({
        where: {
          OR: [
            { reference: event.reference },
            { idempotencyKey: event.reference },
            { providerReference: event.reference },
          ],
        },
      })
    : null;

  if (payment && event.amountMinor && event.amountMinor !== payment.total) {
    await logExecution('ERROR', 'Webhook amount mismatch', {
      provider,
      eventId: event.eventId,
      expected: payment.total.toString(),
      received: event.amountMinor.toString(),
    });
    await prisma.webhookEvent.update({ where: { id: stored.id }, data: { processedAt: await clock.now() } });
    return { duplicate: false, processed: false, reason: 'AMOUNT_MISMATCH', paymentId: payment.id };
  }

  if (payment) {
    const eventProvider: Provider = payment.channel === 'PAYSTACK' ? 'PAYSTACK' : payment.channel === 'FLUTTERWAVE' ? 'FLUTTERWAVE' : 'MOCK';
    const existingProviderTx = await prisma.providerTransaction.findUnique({ where: { reference: event.reference! } });
    if (existingProviderTx?.settledAt && event.status !== 'SUCCESS') {
      await prisma.webhookEvent.update({ where: { id: stored.id }, data: { processedAt: await clock.now() } });
      return { duplicate: false, processed: false, reason: 'OUT_OF_ORDER_EVENT', paymentId: payment.id };
    }
    await prisma.providerTransaction.upsert({
      where: { reference: event.reference! },
      update: {
        status: event.status,
        eventType: event.eventType,
        raw: event.raw as never,
        ...(event.status === 'SUCCESS' ? { settledAt: await clock.now() } : {}),
      },
      create: {
        provider: eventProvider,
        reference: event.reference!,
        idempotencyKey: `webhook:${event.eventId}`,
        status: event.status,
        amount: event.amountMinor ?? payment.total,
        currency: payment.currency,
        eventType: event.eventType,
        payerId: payment.payerId,
        paymentId: payment.id,
        raw: event.raw as never,
        settledAt: event.status === 'SUCCESS' ? await clock.now() : null,
      },
    });
    if (event.status === 'SUCCESS' && payment.status !== 'SUCCESS') {
      // Reconstruct a reservation if the payment previously failed and released it.
      const wallet = await getOrCreateWallet(payment.payerId);
      await reserveFunds({
        walletId: wallet.id,
        amount: payment.total,
        reference: payment.reservationReference ?? `RESERVE:${payment.reference}`,
        paymentId: payment.id,
        description: 'Reservation restored by provider confirmation',
      });
      await settlePayment(payment.id);
    } else if (event.status === 'FAILED' && !['SUCCESS', 'CANCELLED'].includes(payment.status)) {
      await handleProviderFailure(payment.id, 'PROVIDER_REJECTED');
    }
    await prisma.webhookEvent.update({ where: { id: stored.id }, data: { processedAt: await clock.now() } });
    return { duplicate: false, processed: true, paymentId: payment.id };
  }

  await prisma.providerTransaction.upsert({
    where: { reference: event.reference ?? event.eventId },
    update: { status: event.status, raw: event.raw as never, eventType: event.eventType },
    create: {
      provider,
      reference: event.reference ?? event.eventId,
      idempotencyKey: `webhook:${event.eventId}`,
      status: event.status,
      amount: event.amountMinor ?? 0n,
      currency: 'NGN',
      eventType: event.eventType,
      raw: event.raw as never,
    },
  });
  await prisma.webhookEvent.update({ where: { id: stored.id }, data: { processedAt: await clock.now() } });
  return { duplicate: false, processed: false, reason: 'UNKNOWN_REFERENCE' };
}
