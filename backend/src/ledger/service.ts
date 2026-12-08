import { Prisma, type EntryDirection, type LedgerTransactionType } from '@prisma/client';
import { prisma } from '../db';
import { badRequest } from '../errors';
import { clock } from '../clock';

/**
 * Wallet rows are locked for the duration of each mutation, so under high
 * concurrency callers can wait a while for their turn. Prisma's default
 * maxWait of 2s is too short for a burst of idempotent retries.
 */
const TX_OPTIONS = { maxWait: 20_000, timeout: 30_000 };

function transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn, TX_OPTIONS);
}

/**
 * ACCOUNTING MODEL (all amounts are integer kobo)
 *
 * CASH:OPERATIONS (ASSET)                 platform cash, changes only when real/simulated money enters or leaves
 * LIABILITY:AVAILABLE:{walletId}          amount the platform owes to the wallet owner and that is spendable
 * LIABILITY:RESERVED:{walletId}           amount owed to the wallet owner but committed to a pending payment
 * REVENUE:FEES (INCOME)                   transaction fees earned by the platform
 *
 * Funding:       DR CASH:OPERATIONS / CR LIABILITY:AVAILABLE:{wallet}
 * Reservation:   DR LIABILITY:AVAILABLE:{wallet} / CR LIABILITY:RESERVED:{wallet}
 * Release:       DR LIABILITY:RESERVED / CR LIABILITY:AVAILABLE
 * Internal pay:  release + DR LIABILITY:AVAILABLE:{payer} / CR LIABILITY:AVAILABLE:{payee} + CR REVENUE:FEES (fee)
 * External pay:  release + DR LIABILITY:AVAILABLE:{payer} / CR CASH:OPERATIONS (amount) + CR REVENUE:FEES (fee)
 * Refund:        DR LIABILITY:AVAILABLE:{payee} + DR REVENUE:FEES / CR LIABILITY:AVAILABLE:{payer}
 *
 * Every operation posts a balanced LedgerTransaction with a unique reference,
 * so replays and worker retries cannot duplicate financial effects.
 */

export const SYSTEM_ACCOUNTS = [
  { code: 'CASH:OPERATIONS', name: 'Operating cash', type: 'ASSET' as const },
  { code: 'CLEARING:PROVIDERS', name: 'Provider clearing account', type: 'ASSET' as const },
  { code: 'LIABILITY:DEPOSITS', name: 'Customer deposits control', type: 'LIABILITY' as const },
  { code: 'REVENUE:FEES', name: 'Transaction fee revenue', type: 'INCOME' as const },
  { code: 'EXPENSE:PROVIDER_FEES', name: 'Provider fees', type: 'EXPENSE' as const },
  { code: 'EXPENSE:PAYOUTS', name: 'External payouts', type: 'EXPENSE' as const },
  { code: 'SUSPENSE:UNALLOCATED', name: 'Unallocated suspense', type: 'LIABILITY' as const },
];

export const availableAccount = (walletId: string) => `LIABILITY:AVAILABLE:${walletId}`;
export const reservedAccount = (walletId: string) => `LIABILITY:RESERVED:${walletId}`;

type Tx = Prisma.TransactionClient;

export interface LedgerEntryInput {
  accountCode: string;
  direction: EntryDirection;
  amount: bigint;
}

export interface PostTransactionInput {
  reference: string;
  type: LedgerTransactionType;
  description?: string;
  paymentId?: string;
  occurredAt?: Date;
  entries: LedgerEntryInput[];
}

async function ensureAccount(tx: Tx, code: string): Promise<string> {
  const system = SYSTEM_ACCOUNTS.find((account) => account.code === code);
  const walletMatch = /^LIABILITY:(AVAILABLE|RESERVED):(.+)$/.exec(code);
  const account = await tx.ledgerAccount.upsert({
    where: { code },
    update: {},
    create: {
      code,
      name: system?.name ?? (walletMatch ? `${walletMatch[1].toLowerCase()} wallet funds - ${walletMatch[2]}` : code),
      type: system?.type ?? 'LIABILITY',
      walletId: walletMatch?.[2],
    },
  });
  return account.id;
}

async function lockWallet(tx: Tx, walletId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Wallet" WHERE id = ${walletId} FOR UPDATE`;
  if (rows.length === 0) throw badRequest('Wallet not found');
}

async function postTransactionWithin(tx: Tx, input: PostTransactionInput) {
  const debits = input.entries.filter((e) => e.direction === 'DEBIT').reduce((sum, e) => sum + e.amount, 0n);
  const credits = input.entries.filter((e) => e.direction === 'CREDIT').reduce((sum, e) => sum + e.amount, 0n);
  if (debits !== credits) throw badRequest(`Unbalanced ledger transaction ${input.reference}: ${debits} != ${credits}`);
  if (debits <= 0n) throw badRequest('Ledger amount must be positive');
  const existing = await tx.ledgerTransaction.findUnique({ where: { reference: input.reference } });
  if (existing) return existing;
  const accountIds = new Map<string, string>();
  for (const entry of input.entries) {
    if (!accountIds.has(entry.accountCode)) accountIds.set(entry.accountCode, await ensureAccount(tx, entry.accountCode));
  }
  return tx.ledgerTransaction.create({
    data: {
      reference: input.reference,
      type: input.type,
      description: input.description,
      paymentId: input.paymentId,
      occurredAt: input.occurredAt ?? (await clock.now()),
      entries: {
        create: input.entries.map((entry) => ({
          accountId: accountIds.get(entry.accountCode)!,
          direction: entry.direction,
          amount: entry.amount,
        })),
      },
    },
  });
}

/** Posts a standalone balanced transaction (idempotent by reference). */
export async function postTransaction(input: PostTransactionInput) {
  return transaction((tx) => postTransactionWithin(tx, input));
}

export async function creditWallet(input: {
  walletId: string;
  amount: bigint;
  reference: string;
  description?: string;
  paymentId?: string;
}) {
  if (input.amount <= 0n) throw badRequest('Funding amount must be positive');
  return transaction(async (tx) => {
    await lockWallet(tx, input.walletId);
    const existing = await tx.ledgerTransaction.findUnique({ where: { reference: input.reference } });
    if (existing) return tx.wallet.findUniqueOrThrow({ where: { id: input.walletId } });
    await postTransactionWithin(tx, {
      reference: input.reference,
      type: 'WALLET_FUNDING',
      description: input.description ?? 'Wallet funding',
      paymentId: input.paymentId,
      entries: [
        { accountCode: 'CASH:OPERATIONS', direction: 'DEBIT', amount: input.amount },
        { accountCode: availableAccount(input.walletId), direction: 'CREDIT', amount: input.amount },
      ],
      occurredAt: await clock.now(),
    });
    return tx.wallet.update({
      where: { id: input.walletId },
      data: { availableBalance: { increment: input.amount }, ledgerVersion: { increment: 1 } },
    });
  });
}

export async function reserveFunds(input: {
  walletId: string;
  amount: bigint;
  reference: string;
  paymentId?: string;
  description?: string;
}) {
  if (input.amount <= 0n) throw badRequest('Reservation amount must be positive');
  return transaction(async (tx) => {
    await lockWallet(tx, input.walletId);
    // Idempotency check must precede the balance check: a replay of an already
    // applied reservation sees a reduced balance and would otherwise fail.
    const existing = await tx.ledgerTransaction.findUnique({ where: { reference: input.reference } });
    if (existing) return tx.wallet.findUniqueOrThrow({ where: { id: input.walletId } });
    const wallet = await tx.wallet.findUniqueOrThrow({ where: { id: input.walletId } });
    if (wallet.availableBalance < input.amount) throw badRequest('Insufficient wallet balance');
    await postTransactionWithin(tx, {
      reference: input.reference,
      type: 'RESERVATION',
      description: input.description ?? 'Funds reserved for scheduled payment',
      paymentId: input.paymentId,
      entries: [
        { accountCode: availableAccount(input.walletId), direction: 'DEBIT', amount: input.amount },
        { accountCode: reservedAccount(input.walletId), direction: 'CREDIT', amount: input.amount },
      ],
      occurredAt: await clock.now(),
    });
    return tx.wallet.update({
      where: { id: input.walletId },
      data: {
        availableBalance: { decrement: input.amount },
        reservedBalance: { increment: input.amount },
        ledgerVersion: { increment: 1 },
      },
    });
  });
}

export async function releaseReservation(input: {
  walletId: string;
  amount: bigint;
  reservationReference: string;
  paymentId?: string;
  description?: string;
}) {
  // The release has its own idempotency key so it cannot be confused with the
  // reservation transaction it reverses.
  const reference = `RELEASE:${input.reservationReference}`;
  return transaction(async (tx) => {
    await lockWallet(tx, input.walletId);
    const wallet = await tx.wallet.findUniqueOrThrow({ where: { id: input.walletId } });
    const existing = await tx.ledgerTransaction.findUnique({ where: { reference } });
    if (existing) return wallet;
    // Critical safety check: never release funds unless a matching RESERVATION
    // actually exists for this wallet. Otherwise a failed payment with no
    // reservation of its own could consume somebody else's reserved balance.
    const reservation = await tx.ledgerTransaction.findUnique({
      where: { reference: input.reservationReference },
      include: { entries: true },
    });
    const reservedLedgerAccount = await tx.ledgerAccount.findUnique({
      where: { code: reservedAccount(input.walletId) },
    });
    const belongsToWallet =
      reservation?.type === 'RESERVATION' &&
      reservedLedgerAccount !== null &&
      reservation.entries.some((entry) => entry.accountId === reservedLedgerAccount.id);
    if (!belongsToWallet || input.amount <= 0n || wallet.reservedBalance < input.amount) return wallet;
    await postTransactionWithin(tx, {
      reference,
      type: 'RELEASE_RESERVATION',
      description: input.description ?? 'Reservation released',
      paymentId: input.paymentId,
      entries: [
        { accountCode: reservedAccount(input.walletId), direction: 'DEBIT', amount: input.amount },
        { accountCode: availableAccount(input.walletId), direction: 'CREDIT', amount: input.amount },
      ],
      occurredAt: await clock.now(),
    });
    return tx.wallet.update({
      where: { id: input.walletId },
      data: {
        availableBalance: { increment: input.amount },
        reservedBalance: { decrement: input.amount },
        ledgerVersion: { increment: 1 },
      },
    });
  });
}

/** Release a reservation and settle a wallet-to-wallet transfer atomically. */
export async function settleInternalPayment(input: {
  payerWalletId: string;
  payeeWalletId: string;
  amount: bigint;
  fee: bigint;
  reference: string;
  paymentId?: string;
}) {
  const total = input.amount + input.fee;
  return transaction(async (tx) => {
    for (const id of new Set([input.payerWalletId, input.payeeWalletId])) await lockWallet(tx, id);
    const existing = await tx.ledgerTransaction.findUnique({ where: { reference: `SETTLE:${input.reference}` } });
    if (existing) return existing;
    const payer = await tx.wallet.findUniqueOrThrow({ where: { id: input.payerWalletId } });
    if (payer.reservedBalance < total) throw badRequest('Reserved funds are insufficient for settlement');
    const now = await clock.now();
    await postTransactionWithin(tx, {
      reference: `RELEASE:${input.reference}`,
      type: 'RELEASE_RESERVATION',
      description: 'Reservation released on successful payment',
      paymentId: input.paymentId,
      entries: [
        { accountCode: reservedAccount(input.payerWalletId), direction: 'DEBIT', amount: total },
        { accountCode: availableAccount(input.payerWalletId), direction: 'CREDIT', amount: total },
      ],
      occurredAt: now,
    });
    const entries: LedgerEntryInput[] = [
      { accountCode: availableAccount(input.payerWalletId), direction: 'DEBIT', amount: total },
      { accountCode: availableAccount(input.payeeWalletId), direction: 'CREDIT', amount: input.amount },
    ];
    if (input.fee > 0n) entries.push({ accountCode: 'REVENUE:FEES', direction: 'CREDIT', amount: input.fee });
    await postTransactionWithin(tx, {
      reference: `SETTLE:${input.reference}`,
      type: 'INTERNAL_TRANSFER',
      description: 'Internal wallet transfer',
      paymentId: input.paymentId,
      entries,
      occurredAt: now,
    });
    // Net effect on payer: reservation -> reserved, then release -> available,
    // then settlement -> spent. Available stays at its post-reservation value.
    await tx.wallet.update({
      where: { id: input.payerWalletId },
      data: { reservedBalance: { decrement: total }, ledgerVersion: { increment: 1 } },
    });
    await tx.wallet.update({
      where: { id: input.payeeWalletId },
      data: { availableBalance: { increment: input.amount }, ledgerVersion: { increment: 1 } },
    });
    return tx.ledgerTransaction.findUniqueOrThrow({ where: { reference: `SETTLE:${input.reference}` } });
  });
}

/** Release a reservation and settle an external bank payout atomically. */
export async function settleExternalPayment(input: {
  payerWalletId: string;
  amount: bigint;
  fee: bigint;
  reference: string;
  paymentId?: string;
}) {
  const total = input.amount + input.fee;
  return transaction(async (tx) => {
    await lockWallet(tx, input.payerWalletId);
    const existing = await tx.ledgerTransaction.findUnique({ where: { reference: `SETTLE:${input.reference}` } });
    if (existing) return existing;
    const payer = await tx.wallet.findUniqueOrThrow({ where: { id: input.payerWalletId } });
    if (payer.reservedBalance < total) throw badRequest('Reserved funds are insufficient for settlement');
    const now = await clock.now();
    await postTransactionWithin(tx, {
      reference: `RELEASE:${input.reference}`,
      type: 'RELEASE_RESERVATION',
      description: 'Reservation released on successful external payment',
      paymentId: input.paymentId,
      entries: [
        { accountCode: reservedAccount(input.payerWalletId), direction: 'DEBIT', amount: total },
        { accountCode: availableAccount(input.payerWalletId), direction: 'CREDIT', amount: total },
      ],
      occurredAt: now,
    });
    const entries: LedgerEntryInput[] = [
      { accountCode: availableAccount(input.payerWalletId), direction: 'DEBIT', amount: total },
      { accountCode: 'CASH:OPERATIONS', direction: 'CREDIT', amount: input.amount },
    ];
    if (input.fee > 0n) entries.push({ accountCode: 'REVENUE:FEES', direction: 'CREDIT', amount: input.fee });
    await postTransactionWithin(tx, {
      reference: `SETTLE:${input.reference}`,
      type: 'EXTERNAL_TRANSFER',
      description: 'External bank transfer',
      paymentId: input.paymentId,
      entries,
      occurredAt: now,
    });
    await tx.wallet.update({
      where: { id: input.payerWalletId },
      data: { reservedBalance: { decrement: total }, ledgerVersion: { increment: 1 } },
    });
    return tx.ledgerTransaction.findUniqueOrThrow({ where: { reference: `SETTLE:${input.reference}` } });
  });
}

export async function refundInternalPayment(input: {
  paymentId: string;
  reference: string;
  payerWalletId: string;
  payeeWalletId: string;
  amount: bigint;
  fee: bigint;
}) {
  return transaction(async (tx) => {
    const reversalRef = `REVERSAL:${input.reference}`;
    const existing = await tx.ledgerTransaction.findUnique({ where: { reference: reversalRef } });
    if (existing) return existing;
    for (const id of new Set([input.payerWalletId, input.payeeWalletId])) await lockWallet(tx, id);
    const total = input.amount + input.fee;
    const entries: LedgerEntryInput[] = [
      { accountCode: availableAccount(input.payeeWalletId), direction: 'DEBIT', amount: input.amount },
      { accountCode: availableAccount(input.payerWalletId), direction: 'CREDIT', amount: total },
    ];
    if (input.fee > 0n) entries.push({ accountCode: 'REVENUE:FEES', direction: 'DEBIT', amount: input.fee });
    await postTransactionWithin(tx, {
      reference: reversalRef,
      type: 'REVERSAL',
      description: 'Reversal of completed payment',
      paymentId: input.paymentId,
      entries,
      occurredAt: await clock.now(),
    });
    await tx.wallet.update({
      where: { id: input.payerWalletId },
      data: { availableBalance: { increment: total }, ledgerVersion: { increment: 1 } },
    });
    await tx.wallet.update({
      where: { id: input.payeeWalletId },
      data: { availableBalance: { decrement: input.amount }, ledgerVersion: { increment: 1 } },
    });
    return tx.ledgerTransaction.findUniqueOrThrow({ where: { reference: reversalRef } });
  });
}

export async function ledgerBalancesForWallet(walletId: string) {
  const accounts = await prisma.ledgerAccount.findMany({
    where: { walletId, code: { startsWith: 'LIABILITY:' } },
    select: { id: true, code: true },
  });
  const balances = { available: 0n, reserved: 0n };
  for (const account of accounts) {
    const entries = await prisma.ledgerEntry.findMany({
      where: { accountId: account.id },
      select: { direction: true, amount: true },
    });
    const net = entries.reduce((sum, entry) => sum + (entry.direction === 'CREDIT' ? entry.amount : -entry.amount), 0n);
    if (account.code === availableAccount(walletId)) balances.available = net;
    if (account.code === reservedAccount(walletId)) balances.reserved = net;
  }
  return balances;
}

export async function assertLedgerBalanced(): Promise<{ balanced: boolean; discrepancies: string[] }> {
  const transactions = await prisma.ledgerTransaction.findMany({
    include: { entries: { select: { direction: true, amount: true } } },
  });
  const discrepancies: string[] = [];
  for (const transaction of transactions) {
    const debits = transaction.entries.filter((e) => e.direction === 'DEBIT').reduce((s, e) => s + e.amount, 0n);
    const credits = transaction.entries.filter((e) => e.direction === 'CREDIT').reduce((s, e) => s + e.amount, 0n);
    if (debits !== credits) discrepancies.push(`${transaction.reference}: debits ${debits} != credits ${credits}`);
  }
  const wallets = await prisma.wallet.findMany();
  for (const wallet of wallets) {
    const ledger = await ledgerBalancesForWallet(wallet.id);
    if (ledger.available !== wallet.availableBalance || ledger.reserved !== wallet.reservedBalance) {
      discrepancies.push(
        `wallet ${wallet.id}: stored ${wallet.availableBalance}/${wallet.reservedBalance} != ledger ${ledger.available}/${ledger.reserved}`,
      );
    }
  }
  return { balanced: discrepancies.length === 0, discrepancies };
}

export async function seedLedgerAccounts(): Promise<void> {
  await transaction(async (tx) => {
    for (const account of SYSTEM_ACCOUNTS) {
      await tx.ledgerAccount.upsert({ where: { code: account.code }, update: {}, create: account });
    }
  });
}
