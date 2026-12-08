import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../backend/src/db';
import { clock } from '../../backend/src/clock';
import { assertLedgerBalanced, seedLedgerAccounts } from '../../backend/src/ledger/service';
import { createTransfer, executePayment, fundWallet, retryEligiblePayments } from '../../backend/src/payments/service';
import { createBeneficiary, createUser, resetClock, walletBalance } from '../helpers/fixtures';

beforeAll(async () => {
  await seedLedgerAccounts();
});

beforeEach(async () => {
  await resetClock();
});

describe('payment execution', () => {
  it('settles an internal transfer once and remains idempotent on replay', async () => {
    const payer = await createUser({ balance: 100_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Rent recipient' });

    const payment = await createTransfer({
      payerId: payer.id,
      beneficiaryId: beneficiary.id,
      amount: 50_000n,
      pinVerified: true,
      channel: 'INTERNAL',
    });
    expect(payment.status).toBe('SUCCESS');

    expect(await walletBalance(payer.id)).toMatchObject({ available: 50_000n, reserved: 0n });
    expect(await walletBalance(payee.id)).toMatchObject({ available: 50_000n, reserved: 0n });

    const replay = await executePayment(payment.id);
    expect(replay.id).toBe(payment.id);
    expect(replay.status).toBe('SUCCESS');
    expect(await walletBalance(payer.id)).toMatchObject({ available: 50_000n, reserved: 0n });
    expect(await walletBalance(payee.id)).toMatchObject({ available: 50_000n, reserved: 0n });

    const ledgerCount = await prisma.ledgerTransaction.count({ where: { paymentId: payment.id } });
    expect(ledgerCount).toBe(3); // reserve, release, settle
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('fails on insufficient balance and recovers after a top-up without double debit', async () => {
    const payer = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, name: 'External landlord', accountNumber: '1234567890' });

    const failed = await createTransfer({
      payerId: payer.id,
      beneficiaryId: beneficiary.id,
      amount: 40_000n,
      pinVerified: true,
      channel: 'MOCK',
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.failureReason).toMatch(/balance/i);
    expect(await walletBalance(payer.id)).toMatchObject({ available: 0n, reserved: 0n });

    await fundWallet({ userId: payer.id, amount: 100_000n, method: 'MOCK' });
    // Retry backoff must be respected: not eligible immediately after failure.
    expect(await retryEligiblePayments(payer.id)).toHaveLength(0);
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: failed.id } });
    expect(stored.nextRetryAt).toBeTruthy();
    await clock.setSimulated(new Date(stored.nextRetryAt!.getTime() + 1_000));
    const retried = await retryEligiblePayments(payer.id);
    expect(retried).toHaveLength(1);
    expect(retried[0].id).toBe(failed.id);
    expect(retried[0].status).toBe('SUCCESS');
    expect(await walletBalance(payer.id)).toMatchObject({ available: 60_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('allows only one of two concurrent over-budget transfers to succeed', async () => {
    const payer = await createUser({ balance: 100_000n });
    const first = await createBeneficiary({ userId: payer.id, name: 'Payee A', accountNumber: '1111111111' });
    const second = await createBeneficiary({ userId: payer.id, name: 'Payee B', accountNumber: '2222222222' });

    const results = await Promise.all([
      createTransfer({ payerId: payer.id, beneficiaryId: first.id, amount: 60_000n, pinVerified: true, channel: 'MOCK' }),
      createTransfer({ payerId: payer.id, beneficiaryId: second.id, amount: 60_000n, pinVerified: true, channel: 'MOCK' }),
    ]);
    expect(results.filter((payment) => payment.status === 'SUCCESS')).toHaveLength(1);
    expect(results.filter((payment) => payment.status === 'FAILED')).toHaveLength(1);
    expect(await walletBalance(payer.id)).toMatchObject({ available: 40_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('does not redirect a payment when the beneficiary changes after creation', async () => {
    const payer = await createUser({ balance: 10_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Original payee' });
    const payment = await createTransfer({
      payerId: payer.id,
      beneficiaryId: beneficiary.id,
      amount: 5_000n,
      pinVerified: true,
      channel: 'INTERNAL',
    });
    await prisma.beneficiary.update({ where: { id: beneficiary.id }, data: { name: 'Changed payee' } });
    const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.description).toBe('Original payee');
    expect(stored.payeeId).toBe(payee.id);
  });
});
