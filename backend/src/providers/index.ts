import crypto from 'node:crypto';
import { clock } from '../clock';
import type { PaymentChannel, Provider } from '@prisma/client';

export interface ProviderTransferInput {
  idempotencyKey: string;
  reference: string;
  amountMinor: bigint;
  currency: string;
  metadata?: Record<string, unknown>;
}

export interface ProviderResult {
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  providerReference?: string;
  failureReason?: string;
  raw?: Record<string, unknown>;
}

export interface ProviderAdapter {
  readonly provider: Provider;
  transfer(input: ProviderTransferInput): Promise<ProviderResult>;
}

function deterministicScore(key: string): number {
  const hash = crypto.createHash('sha256').update(key).digest();
  return hash.readUInt32BE(0) / 0xffffffff;
}

/** Mock provider: deterministic, idempotent, and useful for automated tests. */
export const mockProvider: ProviderAdapter = {
  provider: 'MOCK',
  async transfer(input) {
    const state = await clock.state();
    if (state.providerDown) {
      return { status: 'FAILED', failureReason: 'PROVIDER_UNAVAILABLE', providerReference: undefined };
    }
    const failureRate = Number(process.env.MOCK_FAILURE_RATE ?? 0);
    if (failureRate > 0 && deterministicScore(input.idempotencyKey) < failureRate) {
      return { status: 'FAILED', failureReason: 'PROVIDER_TIMEOUT' };
    }
    return {
      status: 'SUCCESS',
      providerReference: `MOCK-${crypto.createHash('sha256').update(input.idempotencyKey).digest('hex').slice(0, 16).toUpperCase()}`,
      raw: { simulated: true, idempotencyKey: input.idempotencyKey, reference: input.reference },
    };
  },
};

/** Paystack TEST-mode adapter. Falls back to deterministic simulation when no test key is configured. */
export const paystackProvider: ProviderAdapter = {
  provider: 'PAYSTACK',
  async transfer(input) {
    const secret = process.env.PAYSTACK_SECRET_KEY;
    if (!secret || !secret.startsWith('sk_test_')) return mockProvider.transfer(input);
    const state = await clock.state();
    if (state.providerDown) return { status: 'FAILED', failureReason: 'PROVIDER_UNAVAILABLE' };
    try {
      const response = await fetch('https://api.paystack.co/transfer', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': input.idempotencyKey,
        },
        body: JSON.stringify({
          amount: Number(input.amountMinor),
          currency: input.currency,
          reference: input.reference,
          recipients: [{ type: 'nuban', name: input.metadata?.recipientName ?? 'Demo Recipient', account_number: input.metadata?.accountNumber, bank_code: input.metadata?.bankCode }],
          metadata: { idempotencyKey: input.idempotencyKey },
        }),
      });
      const body = (await response.json()) as { status?: boolean; data?: { reference?: string; status?: string }; message?: string };
      if (!response.ok || body.status === false) {
        return { status: 'FAILED', failureReason: body.message ?? 'PROVIDER_REJECTED' };
      }
      return { status: 'SUCCESS', providerReference: body.data?.reference ?? input.reference, raw: body as unknown as Record<string, unknown> };
    } catch {
      return { status: 'FAILED', failureReason: 'PROVIDER_TIMEOUT' };
    }
  },
};

/** Flutterwave TEST-mode adapter. Falls back to deterministic simulation when no test key is configured. */
export const flutterwaveProvider: ProviderAdapter = {
  provider: 'FLUTTERWAVE',
  async transfer(input) {
    const secret = process.env.FLUTTERWAVE_SECRET_KEY;
    if (!secret) return mockProvider.transfer(input);
    const state = await clock.state();
    if (state.providerDown) return { status: 'FAILED', failureReason: 'PROVIDER_UNAVAILABLE' };
    try {
      const response = await fetch('https://api.flutterwave.com/v3/transfers', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          account_bank: input.metadata?.bankCode,
          account_number: input.metadata?.accountNumber,
          amount: Number(input.amountMinor) / 100,
          currency: input.currency,
          reference: input.reference,
          beneficiary_name: input.metadata?.recipientName ?? 'Demo Recipient',
          meta: { idempotencyKey: input.idempotencyKey },
        }),
      });
      const body = (await response.json()) as { status?: string; data?: { reference?: string }; message?: string };
      if (!response.ok || body.status !== 'success') {
        return { status: 'FAILED', failureReason: body.message ?? 'PROVIDER_REJECTED' };
      }
      return { status: 'SUCCESS', providerReference: body.data?.reference ?? input.reference, raw: body as unknown as Record<string, unknown> };
    } catch {
      return { status: 'FAILED', failureReason: 'PROVIDER_TIMEOUT' };
    }
  },
};

export function adapterFor(channel: PaymentChannel): ProviderAdapter | null {
  if (channel === 'INTERNAL') return null;
  if (channel === 'PAYSTACK') return paystackProvider;
  if (channel === 'FLUTTERWAVE') return flutterwaveProvider;
  return mockProvider;
}

export function providerForChannel(channel: PaymentChannel): Provider {
  if (channel === 'PAYSTACK') return 'PAYSTACK';
  if (channel === 'FLUTTERWAVE') return 'FLUTTERWAVE';
  if (channel === 'INTERNAL') return 'MOCK';
  return 'MOCK';
}
