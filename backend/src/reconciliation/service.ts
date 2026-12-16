import type { ReconciliationIssue, Prisma } from '@prisma/client';
import { prisma } from '../db';
import { clock } from '../clock';
import { assertLedgerBalanced } from '../ledger/service';
import { notFound } from '../errors';

export async function runReconciliation() {
  const run = await prisma.reconciliationRun.create({ data: { status: 'RUNNING' } });
  const records: Array<{
    issue: ReconciliationIssue;
    severity: string;
    entityType: string;
    entityId: string;
    details: Prisma.InputJsonValue;
  }> = [];
  const push = (
    issue: ReconciliationIssue,
    severity: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>,
  ) => records.push({ issue, severity, entityType, entityId, details: details as Prisma.InputJsonValue });

  const payments = await prisma.payment.findMany({ include: { providerTransactions: true } });
  for (const payment of payments) {
    const providerTx = payment.providerTransactions[0];
    // Simulated wallet top-ups have no external provider confirmation by design.
    if (
      payment.status === 'SUCCESS' &&
      payment.channel !== 'INTERNAL' &&
      payment.type !== 'FUNDING' &&
      !providerTx
    ) {
      push('MISSING_PROVIDER_CONFIRMATION', 'WARNING', 'PAYMENT', payment.id, { reference: payment.reference });
    }
    if (payment.status === 'SUCCESS' && providerTx?.status.toUpperCase() === 'FAILED') {
      push('INTERNAL_SUCCESS_PROVIDER_FAILED', 'CRITICAL', 'PAYMENT', payment.id, {
        reference: payment.reference,
        providerStatus: providerTx.status,
      });
    }
    if (providerTx && providerTx.amount !== payment.total) {
      push('AMOUNT_MISMATCH', 'CRITICAL', 'PAYMENT', payment.id, {
        reference: payment.reference,
        internal: payment.total.toString(),
        provider: providerTx.amount.toString(),
      });
    }
    if (payment.status === 'SUCCESS') {
      const settlement = await prisma.ledgerTransaction.findUnique({ where: { reference: `SETTLE:${payment.reference}` } });
      if (!settlement && payment.type !== 'FUNDING') {
        push('MISSING_LEDGER', 'CRITICAL', 'PAYMENT', payment.id, { reference: payment.reference });
      }
    }
  }

  const orphanProviderTx = await prisma.providerTransaction.findMany({ where: { paymentId: null } });
  for (const tx of orphanProviderTx.filter((item) => item.status.toUpperCase() === 'SUCCESS')) {
    push('PROVIDER_SUCCESS_INTERNAL_MISSING', 'CRITICAL', 'PROVIDER_TRANSACTION', tx.id, {
      reference: tx.reference,
      amount: tx.amount.toString(),
    });
  }

  const duplicateEvents = await prisma.$queryRaw<Array<{ provider: string; reference: string; count: bigint }>>`
    SELECT provider::text, reference, COUNT(*)::bigint AS count
    FROM "WebhookEvent"
    WHERE reference IS NOT NULL
    GROUP BY provider, reference
    HAVING COUNT(*) > 1
  `;
  for (const duplicate of duplicateEvents) {
    push(
      'DUPLICATE_EVENT',
      'WARNING',
      'WEBHOOK',
      `${duplicate.provider}:${duplicate.reference}`,
      { provider: duplicate.provider, reference: duplicate.reference, count: Number(duplicate.count) },
    );
  }

  const ledgerCheck = await assertLedgerBalanced();
  for (const discrepancy of ledgerCheck.discrepancies) {
    push('UNBALANCED_LEDGER', 'CRITICAL', 'LEDGER', run.id, { discrepancy });
  }

  if (records.length > 0) {
    await prisma.reconciliationRecord.createMany({ data: records.map((record) => ({ ...record, runId: run.id })) });
  }
  const issueCounts = records.reduce<Record<string, number>>((acc, record) => {
    acc[record.issue] = (acc[record.issue] ?? 0) + 1;
    return acc;
  }, {});
  const providerTransactionsChecked = await prisma.providerTransaction.count();
  const finished = await prisma.reconciliationRun.update({
    where: { id: run.id },
    data: {
      status: 'COMPLETED',
      finishedAt: await clock.now(),
      summary: {
        // Per-issue counts stay at the top level for existing consumers;
        // the unambiguous fields below are the ones to read going forward.
        ...issueCounts,
        issueCounts,
        totalIssues: records.length,
        paymentsChecked: payments.length,
        providerTransactionsChecked,
        // Deprecated alias: this was always the issue count, never a
        // transaction count. Kept so older consumers don't break.
        total: records.length,
        ledgerBalanced: ledgerCheck.balanced,
      } as Prisma.InputJsonValue,
    },
  });
  return { ...finished, records: await prisma.reconciliationRecord.findMany({ where: { runId: run.id } }) };
}

export async function latestReconciliation() {
  const run = await prisma.reconciliationRun.findFirst({ orderBy: { startedAt: 'desc' }, include: { records: true } });
  if (!run) return null;
  return { ...run, records: run.records.map((record) => ({ ...record, details: record.details })) };
}

export async function resolveReconciliationIssue(id: string, status: 'RESOLVED' | 'FALSE_POSITIVE', note?: string) {
  const record = await prisma.reconciliationRecord.findUnique({ where: { id } });
  if (!record) throw notFound('Reconciliation issue not found');
  return prisma.reconciliationRecord.update({
    where: { id },
    data: { status, details: { ...(record.details as Record<string, unknown> ?? {}), resolutionNote: note } as Prisma.InputJsonValue },
  });
}
