import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../../backend/src/db';
import {
  assertLedgerBalanced,
  creditWallet,
  ledgerBalancesForWallet,
  releaseReservation,
  reserveFunds,
  seedLedgerAccounts,
} from '../../backend/src/ledger/service';
import { createUser, walletBalance } from '../helpers/fixtures';

beforeAll(async () => {
  await seedLedgerAccounts();
});

describe('wallet ledger concurrency and idempotency', () => {
  it('applies a funding reference exactly once under 25 concurrent calls', async () => {
    const user = await createUser();
    const reference = `TEST:FUND:CONCURRENT:${user.id}`;
    await Promise.all(
      Array.from({ length: 25 }, () =>
        creditWallet({
          walletId: user.walletId,
          amount: 25_000n,
          reference,
          description: 'Concurrency test funding',
        }),
      ),
    );

    expect(await walletBalance(user.id)).toMatchObject({ available: 25_000n, reserved: 0n });
    expect(await prisma.ledgerTransaction.count({ where: { reference } })).toBe(1);
    const accounts = await ledgerBalancesForWallet(user.walletId);
    expect(accounts.available).toBe(25_000n);
  });

  it('reserves and releases funds exactly once under concurrent retries', async () => {
    const user = await createUser({ balance: 50_000n });
    const reference = `TEST:RESERVE:CONCURRENT:${user.id}`;

    await Promise.all(
      Array.from({ length: 20 }, () =>
        reserveFunds({ walletId: user.walletId, amount: 30_000n, reference }),
      ),
    );
    expect(await walletBalance(user.id)).toMatchObject({ available: 20_000n, reserved: 30_000n });
    expect(await prisma.ledgerTransaction.count({ where: { reference } })).toBe(1);

    await Promise.all(
      Array.from({ length: 20 }, () =>
        releaseReservation({ walletId: user.walletId, amount: 30_000n, reservationReference: reference }),
      ),
    );
    expect(await walletBalance(user.id)).toMatchObject({ available: 50_000n, reserved: 0n });
    expect(await prisma.ledgerTransaction.count({ where: { reference: `RELEASE:${reference}` } })).toBe(1);
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('does not release another payment\'s reservation when a new payment fails', async () => {
    const user = await createUser({ balance: 100_000n });
    const realReference = `TEST:RESERVE:REAL:${user.id}`;
    const bogusReference = `TEST:RESERVE:BOGUS:${user.id}`;

    await reserveFunds({ walletId: user.walletId, amount: 60_000n, reference: realReference });
    expect(await walletBalance(user.id)).toMatchObject({ available: 40_000n, reserved: 60_000n });

    await releaseReservation({ walletId: user.walletId, amount: 60_000n, reservationReference: bogusReference });
    expect(await walletBalance(user.id)).toMatchObject({ available: 40_000n, reserved: 60_000n });

    await releaseReservation({ walletId: user.walletId, amount: 60_000n, reservationReference: realReference });
    expect(await walletBalance(user.id)).toMatchObject({ available: 100_000n, reserved: 0n });
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  });

  it('rejects reservations larger than the available balance', async () => {
    const user = await createUser({ balance: 1_000n });
    await expect(
      reserveFunds({
        walletId: user.walletId,
        amount: 1_001n,
        reference: `TEST:RESERVE:INSUFFICIENT:${user.id}`,
      }),
    ).rejects.toThrow(/Insufficient/i);
    expect(await walletBalance(user.id)).toMatchObject({ available: 1_000n, reserved: 0n });
  });

  it('rejects unbalanced ledger postings and deduplicates balanced ones', async () => {
    const { postTransaction } = await import('../../backend/src/ledger/service');
    const unbalancedRef = `TEST:UNBALANCED:${Date.now()}`;
    await expect(
      postTransaction({
        reference: unbalancedRef,
        type: 'ADJUSTMENT',
        entries: [{ accountCode: 'CASH:OPERATIONS', direction: 'DEBIT', amount: 10n }],
      }),
    ).rejects.toThrow(/Unbalanced/i);
    expect(await prisma.ledgerTransaction.count({ where: { reference: unbalancedRef } })).toBe(0);

    const balancedRef = `TEST:BALANCED:${Date.now()}`;
    const entries = [
      { accountCode: 'CASH:OPERATIONS', direction: 'DEBIT' as const, amount: 10n },
      { accountCode: 'SUSPENSE:UNALLOCATED', direction: 'CREDIT' as const, amount: 10n },
    ];
    const first = await postTransaction({ reference: balancedRef, type: 'ADJUSTMENT', entries });
    const second = await postTransaction({ reference: balancedRef, type: 'ADJUSTMENT', entries });
    expect(second.id).toBe(first.id);
    expect(await prisma.ledgerTransaction.count({ where: { reference: balancedRef } })).toBe(1);
  });
});
