import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhookSignature } from '../../backend/src/providers/webhooks';
import { env } from '../../backend/src/config';

describe('webhook signature verification', () => {
  const body = JSON.stringify({ event: 'charge.success', data: { reference: 'PAY-TEST', status: 'success' } });

  it('accepts a correctly signed mock event', () => {
    const signature = crypto.createHmac('sha256', env.WEBHOOK_SECRET_PAYSTACK).update(body).digest('hex');
    expect(verifyWebhookSignature('MOCK', body, { 'x-mock-signature': signature })).toBe(true);
  });

  it('rejects tampered bodies and missing headers', () => {
    const signature = crypto.createHmac('sha256', env.WEBHOOK_SECRET_PAYSTACK).update(body).digest('hex');
    expect(verifyWebhookSignature('MOCK', `${body} `, { 'x-mock-signature': signature })).toBe(false);
    expect(verifyWebhookSignature('MOCK', body, {})).toBe(false);
  });

  it('accepts Paystack sha512 and Flutterwave sha256 headers', () => {
    const paystack = crypto.createHmac('sha512', env.WEBHOOK_SECRET_PAYSTACK).update(body).digest('hex');
    expect(verifyWebhookSignature('PAYSTACK', body, { 'x-paystack-signature': paystack })).toBe(true);

    const flutterwave = crypto.createHmac('sha256', env.WEBHOOK_SECRET_FLUTTERWAVE).update(body).digest('hex');
    expect(verifyWebhookSignature('FLUTTERWAVE', body, { 'x-flutterwave-signature': flutterwave })).toBe(true);

    const secretHash = crypto.createHash('sha256').update(env.WEBHOOK_SECRET_FLUTTERWAVE).digest('hex');
    expect(verifyWebhookSignature('FLUTTERWAVE', body, { 'verification-hash': secretHash })).toBe(true);
  });
});
