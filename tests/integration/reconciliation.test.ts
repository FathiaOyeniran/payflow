import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../../backend/src/db';
import { assertLedgerBalanced, seedLedgerAccounts } from '../../backend/src/ledger/service';
import { createTransfer } from '../../backend/src/payments/service';
import { runReconciliation } from '../../backend/src/reconciliation/service';
import { createBeneficiary, createUser, resetClock, walletBalance } from '../helpers/fixtures';

beforeAll(async () => {
  await seedLedgerAccounts();
});

describe('reconciliation at scale', () => {
  it('reconciles 500 successful payments with zero issues and a balanced ledger', async () => {
    await resetClock();
    const payer = await createUser({ balance: 1_000_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({
      userId: payer.id,
      walletUserId: payee.id,
      name: 'Reconciliation payee',
    });

    for (let i = 0; i < 500; i += 1) {
      await createTransfer({
        payerId: payer.id,
        beneficiaryId: beneficiary.id,
        amount: 1_000n,
        pinVerified: true,
        channel: 'INTERNAL',
        description: `Reconciliation row ${i + 1}`,
      });
    }

    expect(
      await prisma.payment.count({ where: { payerId: payer.id, status: 'SUCCESS', type: 'WALLET_TRANSFER' } }),
    ).toBe(500);
    expect(await walletBalance(payer.id)).toMatchObject({ available: 500_000n, reserved: 0n });
    expect(await walletBalance(payee.id)).toMatchObject({ available: 500_000n, reserved: 0n });

    const run = await runReconciliation();
    expect(run.status).toBe('COMPLETED');
    expect(run.summary).toMatchObject({ totalIssues: 0, total: 0, ledgerBalanced: true });
    expect(run.summary.paymentsChecked).toBeGreaterThanOrEqual(500);
    expect(run.records).toHaveLength(0);
    expect(await assertLedgerBalanced()).toEqual({ balanced: true, discrepancies: [] });
  }, 180_000);

  it('detects a deliberately corrupted payment and reports it as a critical issue', async () => {
    await resetClock();
    const payer = await createUser({ balance: 10_000n });
    const payee = await createUser();
    const beneficiary = await createBeneficiary({ userId: payer.id, walletUserId: payee.id, name: 'Corruption test' });
    const payment = await createTransfer({
      payerId: payer.id,
      beneficiaryId: beneficiary.id,
      amount: 5_000n,
      pinVerified: true,
      channel: 'INTERNAL',
    });
    // The mock provider already recorded a successful transaction; tamper with
    // its amount so the provider and ledger disagree by 4,999 kobo.
    await prisma.providerTransaction.update({
      where: { paymentId: payment.id },
      data: { amount: 9_999n },
    });

    const run = await runReconciliation();
    expect(run.summary.totalIssues).toBeGreaterThan(0);
    expect(run.summary.total).toBe(run.summary.totalIssues);
    expect(run.records.some((record) => record.issue === 'AMOUNT_MISMATCH' && record.severity === 'CRITICAL')).toBe(
      true,
    );
  });
});
