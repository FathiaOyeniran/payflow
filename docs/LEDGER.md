# Ledger design & exactly-once execution

All monetary values in the database are **integer kobo** (`BigInt`). No floating-point arithmetic is used for money. JSON responses serialize `BigInt` as decimal strings.

## Accounts

| Account | Type | Meaning |
| --- | --- | --- |
| `CASH:OPERATIONS` | Asset | Platform cash. Changes only when simulated money enters or leaves the platform. |
| `LIABILITY:AVAILABLE:{walletId}` | Liability | Amount owed to the wallet owner that is spendable. |
| `LIABILITY:RESERVED:{walletId}` | Liability | Amount owed to the wallet owner but committed to a pending payment. |
| `REVENUE:FEES` | Income | Fees earned by the platform (zero by default in demo config). |

Every `LedgerTransaction` must have equal debits and credits. `postTransaction` checks this before writing and refuses unbalanced postings. Every posting is keyed by a unique `reference`, so replaying the same business event returns the existing transaction instead of posting twice.

## Posting patterns

| Business event | Debit | Credit |
| --- | --- | --- |
| Wallet funding | `CASH:OPERATIONS` | `LIABILITY:AVAILABLE:{payer}` |
| Reservation | `LIABILITY:AVAILABLE:{payer}` | `LIABILITY:RESERVED:{payer}` |
| Release | `LIABILITY:RESERVED:{payer}` | `LIABILITY:AVAILABLE:{payer}` |
| Internal payment | `LIABILITY:AVAILABLE:{payer}` | `LIABILITY:AVAILABLE:{payee}`, `REVENUE:FEES` |
| External payment | `LIABILITY:AVAILABLE:{payer}` | `CASH:OPERATIONS`, `REVENUE:FEES` |
| Reversal | `LIABILITY:AVAILABLE:{payee}`, `REVENUE:FEES` | `LIABILITY:AVAILABLE:{payer}` |

Internal settlement is atomic with the release of the reservation: both ledger transactions and both wallet balance updates happen in one database transaction with both wallet rows locked in a deterministic order.

## Wallet invariants

1. `wallet.availableBalance` equals the net credit-minus-debit balance of `LIABILITY:AVAILABLE:{walletId}`.
2. `wallet.reservedBalance` equals the net credit-minus-debit balance of `LIABILITY:RESERVED:{walletId}`.
3. Balances never go negative: a reservation is rejected when available funds are insufficient.
4. Every ledger transaction balances; every wallet balance is checked against its ledger accounts by `assertLedgerBalanced()`.

## Exactly-once execution

- **Idempotency keys.** Each transfer has a unique `idempotencyKey`; each ledger posting has a unique `reference`. Repeated calls return the existing record.
- **Deterministic occurrence keys.** Schedule occurrences derive their keys from schedule ID + occurrence index, so regenerating a schedule never duplicates an occurrence.
- **Lease-based claims.** The worker claims due occurrences with `claimedAt`, `claimedBy` and `leaseUntil`. Stale claims from crashed workers are reclaimed. A claim is never a payment by itself — only a successful settlement marks an occurrence `SUCCESS`.
- **Reservation before execution.** The first scheduled occurrence reserves funds at creation time. Failed external payments release their reservation without double-debiting.
- **Release safety.** A release is only posted when a matching `RESERVATION` transaction exists for that same wallet. This prevents a failed payment with no reservation of its own from consuming another payment's reserved balance. The release transaction uses the distinct key `RELEASE:{reservationReference}`.
- **Provider webhooks.** Signed events are stored by `eventId` with a unique constraint. Replays are detected and skipped. A provider success can restore a reservation and settle idempotently; a provider failure releases funds through the same guarded path.
- **Beneficiary snapshots.** Schedules and payments capture beneficiary details at creation. Later edits to a beneficiary never redirect an existing obligation.

## Failure and retry model

- Insufficient balance or provider failure marks a payment `FAILED`, releases any reservation, schedules `nextRetryAt` with exponential backoff (5m → 15m → 45m → … capped at 24h), and notifies the payer (plus a top-up reminder for balance failures).
- After `MAX_RETRIES` attempts the payment becomes `PERMANENT_FAILED`; manual retry is blocked once the limit is exhausted.
- Top-up plus `retryEligiblePayments()` preserves the original payment record and reference — no duplicate debit.
- Failed occurrences carry `attempts`, `nextRetryAt` and `lastError` for operator visibility.

## Reconciliation

`runReconciliation()` compares internal payment state, provider transactions, duplicate webhook events and the ledger. It reports:

- `MISSING_PROVIDER_CONFIRMATION` (warning; simulated funding is intentionally excluded)
- `INTERNAL_SUCCESS_PROVIDER_FAILED` (critical)
- `AMOUNT_MISMATCH` (critical)
- `MISSING_LEDGER` (critical)
- `PROVIDER_SUCCESS_INTERNAL_MISSING` (critical)
- `DUPLICATE_EVENT` (warning)
- `UNBALANCED_LEDGER` (critical)

Runs and individual issues are persisted; issues can be resolved or marked false positive from the admin console.
