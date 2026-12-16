import type { Category, Payment, PaymentChannel, PaymentType, Provider, ReconciliationIssue } from '@prisma/client';
import { prisma } from '../db';
import { clock } from '../clock';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { generateReference } from '../auth/security';
import { addRetryInterval, startOfDay } from '../lib/time';
import {
  creditWallet,
  releaseReservation,
  reserveFunds,
  settleExternalPayment,
  settleInternalPayment,
} from '../ledger/service';
import { adapterFor, providerForChannel } from '../providers';
import { notify } from '../notifications/service';
import { env } from '../config';

export interface TransferInput {
  payerId: string;
  beneficiaryId: string;
  amount: bigint;
  fee?: bigint;
  description?: string;
  category?: Category;
  channel?: PaymentChannel;
  pinVerified?: boolean;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
  payeeId?: string | null;
}

function feeFor(amount: bigint, explicit?: bigint): bigint {
  if (explicit !== undefined) return explicit;
  const percent = BigInt(Math.round(env.FEE_PERCENT * 100));
  return (amount * percent) / 10_000n;
}

async function enforceLimits(payerId: string, amount: bigint) {
  const limit = await prisma.transactionLimit.findUnique({ where: { userId: payerId } });
  if (!limit) return;
  if (amount > limit.perTransaction) throw badRequest('Amount exceeds the per-transaction limit');
  const now = await clock.now();
  const dayStart = startOfDay(now);
  const [today, monthStart] = await Promise.all([
    prisma.payment.aggregate({
      where: { payerId, createdAt: { gte: dayStart }, status: { in: ['SUCCESS', 'PROCESSING', 'PENDING'] } },
      _sum: { total: true },
    }),
    prisma.payment.aggregate({
      where: {
        payerId,
        createdAt: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) },
        status: { in: ['SUCCESS', 'PROCESSING', 'PENDING'] },
      },
      _sum: { total: true },
    }),
  ]);
  if ((today._sum.total ?? 0n) + amount > limit.dailyLimit) throw badRequest('Daily transfer limit exceeded');
  if ((monthStart._sum.total ?? 0n) + amount > limit.monthlyLimit) throw badRequest('Monthly transfer limit exceeded');
}

export async function getOrCreateWallet(userId: string) {
  const existing = await prisma.wallet.findUnique({ where: { userId } });
  if (existing) return existing;
  return prisma.wallet.create({ data: { userId, currency: 'NGN' } });
}

function assertSameTransfer(existing: Payment, input: TransferInput): Payment {
  if (existing.payerId !== input.payerId || existing.beneficiaryId !== input.beneficiaryId || existing.amount !== input.amount) {
    throw conflict('This idempotency key was already used for a different transfer');
  }
  return existing;
}

/** Creates and executes a transfer (or records a controlled failure). */
export async function createTransfer(input: TransferInput): Promise<Payment> {
  const beneficiary = await prisma.beneficiary.findUnique({ where: { id: input.beneficiaryId } });
  if (!beneficiary) throw notFound('Beneficiary not found');
  if (beneficiary.userId !== input.payerId) throw forbidden('Beneficiary does not belong to this account');
  if (beneficiary.verificationStatus !== 'VERIFIED') throw badRequest('Beneficiary must be verified before payments');
  if (input.amount <= 0n) throw badRequest('Transfer amount must be greater than zero');
  if (!input.pinVerified) throw forbidden('Transaction PIN verification is required');

  // Idempotent replay: a repeat submission with the same key returns the
  // original payment instead of creating (and paying) a second one. This
  // check runs before limits so a replay is not blocked by its own total.
  if (input.idempotencyKey) {
    const existing = await prisma.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return assertSameTransfer(existing, input);
  }

  const fee = feeFor(input.amount, input.fee);
  const total = input.amount + fee;
  await enforceLimits(input.payerId, total);
  const payerWallet = await getOrCreateWallet(input.payerId);
  const channel = input.channel ?? (beneficiary.walletUserId ? 'INTERNAL' : 'MOCK');
  const payeeId = beneficiary.walletUserId ?? input.payeeId ?? null;
  const now = await clock.now();
  const reference = generateReference('PAY');
  const idempotencyKey = input.idempotencyKey ?? `transfer:${reference}`;

  let payment: Payment;
  try {
    payment = await prisma.payment.create({
      data: {
        reference,
        idempotencyKey,
        payerId: input.payerId,
        payeeId,
        beneficiaryId: beneficiary.id,
        type: channel === 'INTERNAL' ? 'WALLET_TRANSFER' : 'BANK_TRANSFER',
        amount: input.amount,
        fee,
        total,
        status: 'PENDING',
        channel,
        description: input.description ?? beneficiary.name,
        category: input.category ?? beneficiary.category,
        pinVerifiedAt: now,
        maxRetries: env.MAX_RETRIES,
        metadata: input.metadata ? JSON.stringify(input.metadata) : null,
      },
    });
  } catch (error) {
    // Concurrent duplicate submission: the unique idempotency key lost the
    // race, so return the payment the winning request created.
    if (input.idempotencyKey && (error as { code?: string }).code === 'P2002') {
      const existing = await prisma.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return assertSameTransfer(existing, input);
    }
    throw error;
  }

  return executePayment(payment.id);
}

/** Executes a pending/failed payment. Safe to call repeatedly (idempotent). */
export async function executePayment(
  paymentId: string,
  options?: { reservationReference?: string },
): Promise<Payment> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) throw notFound('Payment not found');
  if (payment.status === 'SUCCESS' || payment.status === 'CANCELLED' || payment.status === 'REFUNDED') return payment;
  const reservationReference = options?.reservationReference ?? payment.reservationReference ?? `RESERVE:${payment.reference}`;

  const payerWallet = await getOrCreateWallet(payment.payerId);
  const now = await clock.now();
  await prisma.payment.update({
    where: { id: payment.id },
    data: { status: 'PROCESSING', retryCount: { increment: payment.status === 'FAILED' ? 1 : 0 } },
  });

  try {
    const state = await clock.state();
    if (state.forceInsufficientFunds) throw badRequest('Insufficient wallet balance');
    // For scheduled payments the reservation was already created when the
    // occurrence was materialised; this call is idempotent by reference.
    const reservation = await reserveFunds({
      walletId: payerWallet.id,
      amount: payment.total,
      reference: reservationReference,
      paymentId: payment.id,
      description: `Reservation for ${payment.reference}`,
    });
    if (reservation.availableBalance < 0n) throw badRequest('Insufficient wallet balance');

    let providerResult: { status: 'SUCCESS' | 'FAILED' | 'PENDING'; providerReference?: string; failureReason?: string; raw?: Record<string, unknown> } = {
      status: 'SUCCESS',
    };
    const adapter = adapterFor(payment.channel);
    if (adapter) {
      providerResult = await adapter.transfer({
        idempotencyKey: payment.idempotencyKey,
        reference: payment.reference,
        amountMinor: payment.amount,
        currency: payment.currency,
        metadata: {
          recipientName: payment.description,
          ...(payment.metadata ? (JSON.parse(payment.metadata) as Record<string, unknown>) : {}),
        },
      });
    }

    if (providerResult.status === 'PENDING') {
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'PROCESSING', providerReference: providerResult.providerReference },
      });
      return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    }

    if (providerResult.status === 'FAILED') {
      throw Object.assign(new Error(providerResult.failureReason ?? 'PROVIDER_FAILED'), {
        failureReason: providerResult.failureReason ?? 'PROVIDER_FAILED',
      });
    }

    await recordProviderTransaction(payment, providerResult);
    await settlePayment(payment.id);
    return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
  } catch (error) {
    const reason =
      (error as { failureReason?: string })?.failureReason ??
      (error instanceof Error ? error.message : 'UNKNOWN_FAILURE');
    return markPaymentFailed(payment.id, reason, now, reservationReference);
  }
}

export async function handleProviderFailure(paymentId: string, reason: string) {
  return markPaymentFailed(paymentId, reason, await clock.now(), undefined);
}

async function markPaymentFailed(paymentId: string, reason: string, now: Date, reservationReference?: string) {
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  const effectiveReservationReference = reservationReference ?? payment.reservationReference ?? `RESERVE:${payment.reference}`;
  // Release any reservation so no funds remain locked after a terminal failure.
  const payerWallet = await getOrCreateWallet(payment.payerId);
  await releaseReservation({
    walletId: payerWallet.id,
    amount: payment.total,
    reservationReference: effectiveReservationReference,
    paymentId: payment.id,
    description: 'Reservation released after failed payment',
  });
  const attempts = payment.retryCount + (payment.status === 'FAILED' ? 1 : 0);
  const permanent = attempts >= payment.maxRetries;
  const updated = await prisma.payment.update({
    where: { id: payment.id },
    data: {
      status: permanent ? 'PERMANENT_FAILED' : 'FAILED',
      failureReason: reason,
      retryCount: attempts,
      nextRetryAt: permanent ? null : addRetryInterval(now.getTime(), attempts),
    },
  });
  const title = permanent ? 'Payment permanently failed' : 'Payment failed — retry scheduled';
  await notify({
    userId: payment.payerId,
    type: 'PAYMENT_FAILED',
    title,
    message: `${payment.reference} for ${(payment.amount / 100n).toString()} NGN failed: ${reason}`,
    data: { paymentId: payment.id, reference: payment.reference, reason, retryCount: attempts },
  });
  if (payment.payeeId) {
    await notify({
      userId: payment.payeeId,
      type: 'PAYMENT_FAILED',
      title: 'Expected payment failed',
      message: `A payment of ${(payment.amount / 100n).toString()} NGN could not be completed.`,
      data: { paymentId: payment.id, reference: payment.reference },
    });
  }
  if (/balance/i.test(reason)) {
    await notify({
      userId: payment.payerId,
      type: 'TOP_UP_REMINDER',
      title: 'Top up your wallet to retry',
      message: `Fund ${(payment.total / 100n).toString()} NGN into your wallet to retry ${payment.reference}.`,
      data: { paymentId: payment.id, reference: payment.reference },
    });
  }
  await prisma.scheduleOccurrence.updateMany({
    where: { payment: { id: payment.id } },
    data: { status: permanent ? 'PERMANENT_FAILED' : 'FAILED', attempts, nextRetryAt: updated.nextRetryAt, lastError: reason },
  });
  return updated;
}

async function recordProviderTransaction(
  payment: Payment,
  result: { providerReference?: string; raw?: Record<string, unknown> },
) {
  const provider: Provider = providerForChannel(payment.channel);
  await prisma.providerTransaction.upsert({
    where: { idempotencyKey: payment.idempotencyKey },
    update: {
      status: 'SUCCESS',
      providerReference: result.providerReference,
      raw: result.raw as never,
      settledAt: await clock.now(),
    },
    create: {
      provider,
      reference: payment.reference,
      idempotencyKey: payment.idempotencyKey,
      status: 'SUCCESS',
      amount: payment.total,
      currency: payment.currency,
      paymentId: payment.id,
      payerId: payment.payerId,
      raw: result.raw as never,
      settledAt: await clock.now(),
    },
  });
}

/** Settles an already-authorized payment using balanced ledger entries. Idempotent. */
export async function settlePayment(paymentId: string) {
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  if (payment.status === 'SUCCESS') return payment;
  const payerWallet = await getOrCreateWallet(payment.payerId);
  if (payment.channel === 'INTERNAL' && payment.payeeId) {
    const payeeWallet = await getOrCreateWallet(payment.payeeId);
    await settleInternalPayment({
      payerWalletId: payerWallet.id,
      payeeWalletId: payeeWallet.id,
      amount: payment.amount,
      fee: payment.fee,
      reference: payment.reference,
      paymentId: payment.id,
    });
  } else {
    await settleExternalPayment({
      payerWalletId: payerWallet.id,
      amount: payment.amount,
      fee: payment.fee,
      reference: payment.reference,
      paymentId: payment.id,
    });
  }
  const updated = await prisma.payment.update({
    where: { id: payment.id },
    data: { status: 'SUCCESS', completedAt: await clock.now(), failureReason: null, nextRetryAt: null },
  });
  await prisma.scheduleOccurrence.updateMany({
    where: { payment: { id: payment.id } },
    data: { status: 'SUCCESS', attempts: payment.retryCount + 1, lastError: null },
  });
  if (payment.metadata) {
    try {
      const metadata = JSON.parse(payment.metadata) as { installmentId?: string };
      if (metadata.installmentId) {
        await completeInstallment(metadata.installmentId, payment.id);
      }
    } catch {
      // Metadata is best-effort auxiliary information.
    }
  }
  await notify({
    userId: payment.payerId,
    type: 'PAYMENT_SUCCESS',
    title: 'Payment completed',
    message: `${payment.description ?? 'Payment'} of ${(payment.amount / 100n).toString()} NGN was completed successfully.`,
    data: { paymentId: payment.id, reference: payment.reference },
  });
  if (payment.payeeId) {
    await notify({
      userId: payment.payeeId,
      type: 'PAYMENT_SUCCESS',
      title: 'Payment received',
      message: `You received ${(payment.amount / 100n).toString()} NGN from ${payment.description ?? 'a payment'}.`,
      data: { paymentId: payment.id, reference: payment.reference },
    });
  }
  return updated;
}

async function completeInstallment(installmentId: string, paymentId: string) {
  const installment = await prisma.installment.findUnique({ where: { id: installmentId } });
  if (!installment || installment.status === 'PAID') return;
  await prisma.installment.update({ where: { id: installmentId }, data: { status: 'PAID', paymentId } });
  const plan = await prisma.installmentPlan.update({
    where: { id: installment.planId },
    data: { paidCount: { increment: 1 } },
  });
  if (plan.paidCount >= plan.count && plan.status === 'ACTIVE') {
    await prisma.installmentPlan.update({ where: { id: plan.id }, data: { status: 'COMPLETED' } });
    await notify({
      userId: plan.payerId,
      type: 'INSTALLMENT_COMPLETED',
      title: 'Installment plan completed',
      message: `"${plan.title}" has been fully paid.`,
      data: { planId: plan.id },
    });
    await notify({
      userId: plan.payeeId,
      type: 'INSTALLMENT_COMPLETED',
      title: 'Installments complete',
      message: `All installments for "${plan.title}" have been received.`,
      data: { planId: plan.id },
    });
  }
}

/** Retry eligible failed payments, preserving the original payment record. */
export async function retryFailedPayment(paymentId: string): Promise<Payment> {
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  if (!['FAILED', 'PERMANENT_FAILED'].includes(payment.status)) throw badRequest('Only failed payments can be retried');
  if (payment.retryCount >= payment.maxRetries && payment.status === 'PERMANENT_FAILED') {
    throw badRequest('Retry limit exhausted for this payment');
  }
  await prisma.payment.update({ where: { id: payment.id }, data: { status: 'PENDING' } });
  return executePayment(payment.id);
}

export async function retryEligiblePayments(userId?: string) {
  const now = await clock.now();
  const payments = await prisma.payment.findMany({
    where: {
      status: 'FAILED',
      ...(userId ? { payerId: userId } : {}),
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
    },
    take: 50,
    orderBy: { createdAt: 'asc' },
  });
  const results: Payment[] = [];
  for (const payment of payments) results.push(await retryFailedPayment(payment.id));
  return results;
}

export async function fundWallet(input: {
  userId: string;
  amount: bigint;
  method?: 'BANK_TRANSFER' | 'CARD' | 'MOCK';
  provider?: PaymentChannel;
  accountReference?: string;
}) {
  if (input.amount <= 0n) throw badRequest('Funding amount must be greater than zero');
  const wallet = await getOrCreateWallet(input.userId);
  const reference = generateReference('FUND');
  const idempotencyKey = `fund:${reference}`;
  const channel = input.provider ?? (input.method === 'CARD' ? 'PAYSTACK' : 'MOCK');
  const payment = await prisma.payment.create({
    data: {
      reference,
      idempotencyKey,
      payerId: input.userId,
      type: 'FUNDING',
      amount: input.amount,
      fee: 0n,
      total: input.amount,
      status: 'PROCESSING',
      channel,
      direction: 'CREDIT',
      description: `Wallet funding via ${input.method ?? 'simulated bank transfer'}`,
      metadata: JSON.stringify({ method: input.method ?? 'MOCK', accountReference: input.accountReference }),
    },
  });
  const adapter = adapterFor(channel);
  const result = adapter
    ? await adapter.transfer({
        idempotencyKey,
        reference,
        amountMinor: input.amount,
        currency: 'NGN',
        metadata: { method: input.method ?? 'MOCK' },
      })
    : { status: 'SUCCESS' as const };

  if (result.status !== 'SUCCESS') {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'PERMANENT_FAILED', failureReason: result.failureReason ?? 'PROVIDER_FAILED' },
    });
    throw conflict(`Funding failed: ${result.failureReason ?? 'PROVIDER_FAILED'}`);
  }
  await creditWallet({
    walletId: wallet.id,
    amount: input.amount,
    reference: `FUND:${reference}`,
    paymentId: payment.id,
    description: 'Wallet funding',
  });
  await prisma.payment.update({
    where: { id: payment.id },
    data: { status: 'SUCCESS', completedAt: await clock.now(), providerReference: result.providerReference },
  });
  await notify({
    userId: input.userId,
    type: 'WALLET_FUNDED',
    title: 'Wallet funded',
    message: `${(input.amount / 100n).toString()} NGN was added to your wallet.`,
    data: { paymentId: payment.id, reference },
  });
  await retryEligiblePayments(input.userId);
  return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
}

export async function cancelPayment(paymentId: string, actorId: string) {
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  if (['SUCCESS', 'CANCELLED', 'REFUNDED'].includes(payment.status)) throw badRequest('This payment can no longer be cancelled');
  const wallet = await getOrCreateWallet(payment.payerId);
  await releaseReservation({
    walletId: wallet.id,
    amount: payment.total,
    reservationReference: `RESERVE:${payment.reference}`,
    paymentId: payment.id,
    description: 'Reservation released after cancellation',
  });
  await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED', failureReason: 'CANCELLED_BY_USER' } });
  await notify({
    userId: actorId,
    type: 'PAYMENT_CANCELLED',
    title: 'Payment cancelled',
    message: `${payment.reference} was cancelled. Reserved funds were released.`,
    data: { paymentId: payment.id },
  });
  return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
}

export function serializePayment(payment: Payment) {
  return {
    ...payment,
    amount: payment.amount.toString(),
    fee: payment.fee.toString(),
    total: payment.total.toString(),
  };
}

export const paymentIssueMap: Record<string, ReconciliationIssue> = {
  PROVIDER_UNAVAILABLE: 'MISSING_PROVIDER_CONFIRMATION',
};
