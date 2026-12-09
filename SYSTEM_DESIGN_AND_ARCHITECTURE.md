# System Design & Architecture — Payflow

> Scheduled payments and transfers platform. **Simulation-first:** no real money moves; provider integrations are test/simulated adapters.

This document describes the architecture that is actually implemented in this repository. It is intentionally grounded in code: every component, invariant and flow below maps to a file listed in the [code map](#17-code-map).

### Project snapshot

| Item | Value |
| --- | --- |
| Project | Payflow — Scheduled Payments & Transfers Platform |
| Frontend | React 19, TypeScript, Vite, Tailwind, shadcn-style components, TanStack Query, React Hook Form, Zod, Recharts |
| Backend | Node.js, Express, TypeScript, Prisma, PostgreSQL |
| Optional infrastructure | Redis + BullMQ (scheduler trigger only) |
| Money model | Integer minor units (kobo), `bigint` in code, `BIGINT` in PostgreSQL |
| Execution model | DB-backed scheduler with expiring leases; provider adapters simulated/test-only |
| Deployment | Single API container serving `/api` and the built SPA; PostgreSQL required, Redis optional |
| Companion docs | [`README.md`](./README.md), [`docs/LEDGER.md`](./docs/LEDGER.md), [`docs/TEST_REPORT.md`](./docs/TEST_REPORT.md), [`docs/CHECKLIST.md`](./docs/CHECKLIST.md) |

### Contents

1. [Scope, goals and constraints](#1-scope-goals-and-constraints)
2. [Design principles](#2-design-principles)
3. [System context](#3-system-context-c4-level-1)
4. [Container architecture](#4-container-architecture-c4-level-2)
5. [Backend components](#5-backend-component-architecture)
6. [Data architecture](#6-data-architecture)
7. [Core domain flows](#7-core-domain-flows)
8. [Ledger design and invariants](#8-ledger-design-and-invariants)
9. [Idempotency and exactly-once map](#9-idempotency-and-exactly-once-map)
10. [Security architecture](#10-security-architecture)
11. [API design](#11-api-design)
12. [Deployment topology](#12-deployment-topology)
13. [Failure modes and recovery](#13-failure-modes-and-recovery)
14. [Observability and operations](#14-observability-and-operations)
15. [Performance and scalability](#15-performance-and-scalability)
16. [Trade-offs](#16-trade-offs-and-deliberate-choices)
17. [Code map](#17-code-map)

---

## 1. Scope, goals and constraints

### Functional scope

- Wallet funding, balance, reserved balance and ledger history.
- Immediate transfers (internal wallet-to-wallet and external bank payout).
- Recurring scheduled payments: daily, weekly, monthly, last-Friday, custom weekdays.
- Installment plans (equal or custom splits).
- Bulk payroll: CSV/manual import → validation → approval → execution.
- Double-entry ledger, reconciliation, notifications, receipts.
- Role-based dashboards (Payer, Payee, Approver, Admin).
- Developer **Time Travel Simulator** exercising the real scheduler/ledger/webhook services.
- Demo seed data and automated tests, including crash recovery and replay.

### Non-functional goals

| Goal | Design response |
| --- | --- |
| Financial correctness | Integer minor units, balanced double-entry postings, DB transactions with row locks |
| Effectively-once payment execution | Unique keys at occurrence, ledger and provider levels; deterministic keys for bulk/scheduled payments |
| Crash safety | Expiring leases on occurrences + recovery sweep each scheduler tick |
| Deterministic recurrence | Calendar arithmetic in the schedule's IANA timezone via Luxon |
| Replay-safe webhooks | Signature verification + unique `(provider, eventId)` persistence + idempotent settlement |
| Auditability | Append-only ledger transactions/entries, execution logs, audit logs, notifications |
| Testability | Injectable clock/flags, mock provider, isolated test schema |
| No real money | `MOCK` provider default; Paystack/Flutterwave only when test keys are configured |

### Explicit non-goals

- Real payment rails, KYC, FX, interest, chargebacks against real networks.
- Multi-region active-active writes.
- PCI card data storage (no card data is handled).

---

## 2. Design principles

1. **The database is the source of truth.** Scheduling state lives in PostgreSQL, not in Redis or process memory. BullMQ is an optional trigger adapter, never the owner of correctness.
2. **Money is never a float.** All amounts are `BIGINT` kobo in the database and `bigint` in TypeScript. JSON responses serialize bigints as strings to avoid precision loss.
3. **Every state transition is idempotent.** A retry, duplicate webhook or duplicated scheduler tick must converge to the same result.
4. **Reserve, then settle.** Funds are reserved when a schedule is created or an occurrence is claimed, and only converted into a spend during settlement.
5. **Balanced by construction.** A ledger transaction is only committed if its debits equal its credits.
6. **Time is injected.** Application code calls `clock.now()`; the simulator can move that clock without changing real time.
7. **Fail closed on money, fail open on availability only where safe.** Insufficient funds and invalid signatures abort; optional BullMQ failure falls back to the DB scheduler.

---

## 3. System context (C4 level 1)

```mermaid
flowchart LR
    Payer["Payer / Business user"]
    Payee["Payee"]
    Approver["Approver"]
    Admin["Admin / Developer"]

    subgraph Payflow["Payflow platform (simulated money)"]
        SPA["React SPA"]
        API["Express API + scheduler"]
        DB[("PostgreSQL")]
    end

    Providers["Payment providers<br/>MOCK / Paystack test / Flutterwave test"]
    Redis["Redis (optional)"]

    Payer --> SPA
    Payee --> SPA
    Approver --> SPA
    Admin --> SPA

    SPA -->|"HTTPS REST + httpOnly cookie"| API
    API --> DB
    API -.->|"optional BullMQ tick"| Redis
    API -->|"signed webhook callbacks"| Providers
    Providers -->|"HMAC-signed webhooks"| API
```

The system is a modular monolith: one deployable API process containing HTTP routes, domain services and a scheduler worker, backed by one relational database. This keeps transactions and invariants simple while preserving clear module boundaries.

---

## 4. Container architecture (C4 level 2)

```mermaid
flowchart TB
    subgraph Browser
        UI["React 19 + TypeScript + Vite<br/>Tailwind + shadcn-style components<br/>TanStack Query + React Hook Form + Zod + Recharts"]
    end

    subgraph Node["Node.js process"]
        HTTP["Express HTTP layer<br/>helmet, CORS allowlist, cookie parser,<br/>rate limiter, zod validation, error mapper"]
        AUTH["Auth module<br/>JWT cookie, bcrypt, PIN, RBAC"]
        DOMAIN["Domain services<br/>wallet, transfers, schedules, installments,<br/>bulk, ledger, reconciliation, notifications"]
        SCHED["Scheduler worker<br/>materialize → recover → notify → claim → execute"]
        PROV["Provider adapters<br/>MOCK, Paystack test, Flutterwave test"]
        STATIC["Static SPA hosting<br/>dist/web"]
    end

    PG[("PostgreSQL<br/>Prisma models + raw SKIP LOCKED claim")]
    REDIS[("Redis<br/>optional BullMQ trigger")]
    EXT["Provider test APIs"]

    UI -->|"/api/* via Vite proxy or same origin"| HTTP
    HTTP --> AUTH
    HTTP --> DOMAIN
    HTTP --> STATIC
    SCHED --> DOMAIN
    DOMAIN --> PG
    SCHED --> PG
    AUTH --> PG
    PROV --> EXT
    EXT -->|"webhooks"| HTTP
    SCHED -. "USE_BULLMQ=true" .-> REDIS
```

**Runtime modes**

| Mode | Web | API | Scheduler |
| --- | --- | --- | --- |
| Local dev | Vite `:5173`, proxies `/api` to `:4000` | `tsx watch` on `:4000` | In-process `setInterval` |
| Local production build | `dist/web` served by Express | `node dist-api/server.js` | In-process |
| Docker Compose | Built into API image | Container `:4000` | In-process, optional Redis |
| Tests | none | Supertest against `createApp()` | Explicit `runSchedulerOnce()` calls |

---

## 5. Backend component architecture

```mermaid
flowchart LR
    subgraph HTTP["HTTP edge"]
        R1["/api/auth"]
        R2["/api/wallet"]
        R3["/api/transfers"]
        R4["/api/schedules"]
        R5["/api/installments"]
        R6["/api/beneficiaries"]
        R7["/api/bulk-payments"]
        R8["/api/transactions"]
        R9["/api/payee"]
        R10["/api/admin"]
        R11["/api/notifications"]
        R12["/api/dev"]
        R13["/api/webhooks"]
    end

    subgraph Services["Domain services"]
        S1["payments/service"]
        S2["scheduling/service"]
        S3["ledger/service"]
        S4["providers/index"]
        S5["providers/webhooks"]
        S6["reconciliation/service"]
        S7["notifications/service"]
        S8["installments/routes"]
        S9["bulk/routes"]
    end

    subgraph Infra["Infrastructure"]
        C1["clock"]
        C2["db (Prisma)"]
        C3["lib/money"]
        C4["lib/time"]
        C5["auth/security + middleware"]
        C6["config (zod env)"]
    end

    R1 --> C5
    R2 --> S1
    R3 --> S1
    R4 --> S2
    R5 --> S2
    R6 --> S1
    R7 --> S9
    R8 --> S3
    R9 --> S1
    R10 --> S6
    R11 --> S7
    R12 --> S2
    R13 --> S5

    S1 --> S3
    S1 --> S4
    S1 --> S7
    S2 --> S3
    S2 --> S7
    S5 --> S1
    S5 --> S3
    S6 --> S3
    S9 --> S1
    S8 --> S2

    S1 --> C1
    S2 --> C1
    S3 --> C1
    S5 --> C1
    S1 --> C2
    S2 --> C2
    S3 --> C2
    S5 --> C2
    S6 --> C2
    S7 --> C2
    S8 --> C2
    S9 --> C2
```

### Module responsibilities

| Module | Responsibility | Key file |
| --- | --- | --- |
| Auth | Register/login/logout, email verification, password reset, PIN, JWT cookie, RBAC middleware | `backend/src/auth/*` |
| Payments | Transfer creation, limits, execution, retries, funding, refunds, status transitions | `backend/src/payments/service.ts` |
| Ledger | Accounts, balanced postings, reservation/release/settlement/reversal, balance assertions | `backend/src/ledger/service.ts` |
| Scheduling | Schedule validation, occurrence generation, first-occurrence reservation, cancellation/pause | `backend/src/scheduling/service.ts` |
| Worker | Materialization horizon, stale-lease recovery, `SKIP LOCKED` claim, execution, notifications | `backend/src/scheduling/worker.ts` |
| Providers | Adapter interface, deterministic mock, test-mode Paystack/Flutterwave | `backend/src/providers/index.ts` |
| Webhooks | Raw-body HMAC verification, normalization, dedupe, replay-safe settlement | `backend/src/providers/webhooks.ts` |
| Reconciliation | Cross-check payments vs provider transactions vs ledger, issue lifecycle | `backend/src/reconciliation/service.ts` |
| Notifications | In-app notifications + execution log | `backend/src/notifications/service.ts` |
| Clock | DB-backed simulated time and fault flags | `backend/src/clock.ts` |
| Money/time | Safe minor-unit parsing, deterministic recurrence, retry backoff | `backend/src/lib/*` |

---

## 6. Data architecture

Prisma models are grouped into the following domains.

```mermaid
erDiagram
    User ||--o| Wallet : owns
    User ||--o{ Beneficiary : creates
    Business ||--o{ BusinessMember : has
    User ||--o{ BusinessMember : joins
    User ||--o{ PaymentSchedule : schedules
    Beneficiary ||--o{ PaymentSchedule : receives
    PaymentSchedule ||--o{ ScheduleOccurrence : generates
    ScheduleOccurrence ||--o| Payment : executes
    Payment ||--o{ LedgerTransaction : posts
    LedgerTransaction ||--o{ LedgerEntry : contains
    LedgerAccount ||--o{ LedgerEntry : aggregates
    Payment ||--o{ ProviderTransaction : confirms
    ReconciliationRun ||--o{ ReconciliationRecord : reports
    Business ||--o{ BulkPaymentBatch : owns
    BulkPaymentBatch ||--o{ BulkPaymentItem : contains
    InstallmentPlan ||--o{ Installment : splits
    Installment ||--o| Payment : pays
    User ||--o{ Approval : decides
    User ||--o{ Notification : receives
```

### Domain groups

| Group | Models | Notes |
| --- | --- | --- |
| Identity & tenancy | `User`, `UserToken`, `Business`, `BusinessMember` | Roles `PAYER/PAYEE/APPROVER/ADMIN`; business roles `OWNER/APPROVER/MEMBER` |
| Money containers | `Wallet`, `WalletAccount`, `BankAccount` | `Wallet` stores available/reserved balances and a `ledgerVersion` |
| Beneficiaries | `Beneficiary` | Snapshot copied into schedules and payments at creation time |
| Scheduling | `PaymentSchedule`, `ScheduleOccurrence` | Occurrence uniqueness on `(scheduleId, occurrenceIndex)` and `(scheduleId, scheduledFor)` |
| Payments | `Payment`, `ProviderTransaction`, `InstallmentPlan`, `Installment`, `BulkPaymentBatch`, `BulkPaymentItem`, `Approval`, `Receipt` | Payment idempotency + occurrence uniqueness |
| Ledger & integrity | `LedgerAccount`, `LedgerTransaction`, `LedgerEntry`, `ReconciliationRun`, `ReconciliationRecord` | Append-only postings; unique ledger reference |
| Operations | `WebhookEvent`, `Notification`, `AuditLog`, `TransactionLimit`, `SimulationState`, `ExecutionLog` | Dedupe, auditing, simulator state |

### Money representation

- Database: `BigInt` columns, minor units (kobo).
- API input: integer string (e.g. `"50000"`), validated with `/^\d+$/` and `toMinor`.
- API output: automatic JSON replacer turns `bigint` into string.
- Arithmetic: `bigint` only; fees computed as `(amount * percentBasisPoints) / 10_000n`.

---

## 7. Core domain flows

### 7.1 Wallet funding

1. Client requests a simulated top-up (or the simulator's `/api/dev/top-up`).
2. `fundWallet` creates a `FUNDING` payment and, on success, calls `creditWallet`.
3. `creditWallet` locks the wallet row, checks the ledger reference for idempotency, posts:
   - **DEBIT** `CASH:OPERATIONS`
   - **CREDIT** `LIABILITY:AVAILABLE:{walletId}`
4. Wallet `availableBalance` increments and `ledgerVersion` advances in the same transaction.

### 7.2 Immediate transfer

```mermaid
sequenceDiagram
    autonumber
    actor Payer
    participant API as Transfers API
    participant Pay as payments/service
    participant Led as ledger/service
    participant Prov as Provider adapter
    participant DB as PostgreSQL

    Payer->>API: POST /api/transfers (beneficiary, amount, PIN)
    API->>Pay: createTransfer()
    Pay->>DB: validate user, beneficiary, limits, PIN
    Pay->>DB: insert Payment PENDING (unique reference + idempotency key)
    Pay->>Led: reserveFunds(RESERVE:{reference})
    alt insufficient balance
        Led-->>Pay: error
        Pay->>DB: mark FAILED + notify top-up
        Pay-->>API: failure
    else reserved
        Pay->>Prov: transfer(idempotencyKey)
        alt provider SUCCESS and internal
            Pay->>Led: settleInternalPayment()
        else provider SUCCESS and external
            Pay->>Led: settleExternalPayment()
        else provider failure
            Pay->>Led: releaseReservation()
            Pay->>DB: FAILED + schedule retry with backoff
        end
        Pay-->>API: payment result
    end
    API-->>Payer: payment + receipt
```

Retrying the same payment (`POST /api/transfers/:id/retry` or confirm) calls `executePayment` again: it returns immediately for `SUCCESS`/`CANCELLED`/`REFUNDED`, reuses the same reservation reference, reuses the same provider idempotency key, and reuses the same settlement reference. HTTP-level duplicate submission of a *new* transfer is not deduplicated by a client key (the route does not accept one); bulk and scheduled flows use deterministic keys instead.

**Payment state machine**

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PROCESSING
    PENDING --> FAILED
    PROCESSING --> SUCCESS
    PROCESSING --> FAILED
    FAILED --> PROCESSING: retry eligible
    FAILED --> PERMANENT_FAILED: max retries
    PENDING --> CANCELLED
    SUCCESS --> REFUNDED: internal reversal
```

External payouts are attempted once per execution; failed attempts release the reservation and become retryable until `maxRetries` is exhausted. Retry delay is exponential: 5 min, 15 min, 45 min, capped at 24 h (`addRetryInterval`).

### 7.3 Scheduled execution and crash recovery

Two layers cooperate:

1. **Materialization** (`materializeOccurrences`) generates occurrence rows up to a horizon (`CLOCK_LOOKAHEAD_HOURS`, default 48 h) using deterministic keys `${scheduleId}:${index}:${scheduledForMs}` and `createMany({ skipDuplicates: true })`. Concurrent ticks and repeated ticks are safe.
2. **Execution** (`runSchedulerOnce`) runs on every poll:

```mermaid
sequenceDiagram
    autonumber
    participant W as Scheduler worker
    participant DB as PostgreSQL
    participant Pay as payments/service
    participant Led as ledger/service

    W->>DB: pauseWorker flag?
    alt paused
        W-->>W: skip tick
    else active
        W->>DB: materialize due schedules up to horizon
        W->>DB: release leases where leaseUntil < now
        W->>DB: notify upcoming occurrences (24h window, once)
        W->>DB: UPDATE ... FOR UPDATE SKIP LOCKED
        Note over W,DB: claim PENDING/FAILED due occurrences, set CLAIMED + leaseUntil
        loop each claimed occurrence
            W->>DB: mark PROCESSING
            W->>DB: existing payment? SUCCESS/CANCELLED/PERMANENT_FAILED short-circuit
            W->>Led: idempotent recovery reserve RESERVE:OCC:{occurrenceId}
            W->>DB: create Payment bound to occurrence (unique occurrenceId)
            W->>Pay: executePayment(payment.id)
            Pay->>Led: settle or release
            W->>DB: occurrence SUCCESS / PERMANENT_FAILED / FAILED
        end
    end
```

**Occurrence state machine**

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> CLAIMED: claim with lease
    PENDING --> SKIPPED
    CLAIMED --> PROCESSING
    CLAIMED --> PENDING: stale lease recovery
    PROCESSING --> SUCCESS
    PROCESSING --> FAILED
    PROCESSING --> PENDING: stale lease recovery
    FAILED --> CLAIMED: retry when due
    FAILED --> PERMANENT_FAILED
    PENDING --> CANCELLED
```

Why this is crash-safe:

- A crash after claim leaves `CLAIMED`/`PROCESSING` with an expiring `leaseUntil`; the next tick resets it to `PENDING` (or `SUCCESS` if a payment already succeeded).
- `Payment.occurrenceId` is unique, so two workers cannot create two payments for one occurrence.
- The reservation reference is deterministic, so re-reserving after a crash is a no-op.
- Settlement uses `SETTLE:{reference}` idempotency, so a crash between settlement and status update converges on replay.

### 7.4 Recurrence engine

`generateOccurrences` uses Luxon calendar math in the schedule timezone:

- `DAILY` / `WEEKLY`: add days/weeks with `interval`.
- `MONTHLY`: `start.plus({ months })`, then clamp day to `min(start.day, target.daysInMonth)`. This makes 31 Jan → 28/29 Feb → 31 Mar deterministic.
- `LAST_FRIDAY`: computes the last Friday of each month in the zone.
- `CUSTOM`: expands selected ISO weekdays (1=Mon … 7=Sun) from the start week, sorted, deduped.
- `ONE_TIME`: exactly one occurrence.

Generation is bounded by horizon, end date, `maxOccurrences`, and a hard cap (`limit`, max 10,000). This prevents runaway expansion.

### 7.5 Webhook ingestion and replay safety

```mermaid
sequenceDiagram
    autonumber
    participant Prov as Provider
    participant API as /api/webhooks/:provider
    participant WH as providers/webhooks
    participant DB as PostgreSQL
    participant Pay as payments/service
    participant Led as ledger/service

    Prov->>API: raw JSON body + HMAC signature header
    API->>WH: verifyWebhookSignature(rawBody, headers)
    alt invalid signature
        WH-->>Prov: 401
    else valid
        WH->>DB: upsert WebhookEvent (provider, eventId) unique
        alt duplicate event
            DB-->>WH: existing record
            WH-->>Prov: 200 duplicate, no side effect
        else new event
            WH->>DB: load payment by reference
            WH->>Pay: settlePayment / handleProviderFailure
            Pay->>Led: idempotent settlement or release
            WH->>DB: mark event processed
            WH-->>Prov: 200
        end
    end
```

- Signature: Paystack uses HMAC-SHA512 of the raw body in `x-paystack-signature`; Flutterwave accepts either `verification-hash` (SHA-256 of the configured secret) or an HMAC-SHA256 body signature in `x-flutterwave-signature`; the mock provider uses an HMAC-SHA256 dev signature. All comparisons are timing-safe.
- Raw body is captured in `express.json({ verify })`, so verification is over exact bytes.
- `WebhookEvent` has `@@unique([provider, eventId])`; replays are recorded once and processed at most once.
- The simulator can replay events up to 10 times; assertions confirm balances do not change.

### 7.6 Bulk payments and approvals

```mermaid
sequenceDiagram
    autonumber
    actor Creator
    actor Approver
    participant API as Bulk API
    participant DB as PostgreSQL
    participant Pay as payments/service

    Creator->>API: POST /api/bulk-payments/import (CSV) or /
    API->>DB: create batch DRAFT + items (PENDING/INVALID)
    Creator->>API: POST /api/bulk-payments/:id/submit
    API->>DB: reject if invalid rows; status PENDING_APPROVAL
    API->>DB: notify business approvers
    Approver->>API: POST /api/bulk-payments/:id/approve
    API->>DB: verify membership, status, self-approval guard, unique approval
    API->>DB: batch APPROVED
    loop each pending item
        API->>Pay: createTransfer(idempotencyKey = bulk:{itemId})
        Pay-->>API: payment status
        API->>DB: item status + paymentId
    end
    API->>DB: batch COMPLETED
```

Guards:

- Only the creator can submit their draft.
- Batch must be `PENDING_APPROVAL` to approve/reject.
- Self-approval is forbidden unless the simulator flag `allowSelfApproval` is set.
- One approval per `(entityType, entityId, approverId)`.
- Invalid rows block submission.
- Per-item idempotency key prevents duplicate payouts if approval is retried.

### 7.7 Installments

`POST /api/installments` validates a verified beneficiary, splits the total evenly (remainder assigned to the last installment) or accepts custom amounts that must sum exactly to the total, generates N dates, creates an `InstallmentPlan`, then creates one `ONE_TIME` schedule per installment. Each schedule materializes a single occurrence and books a receipt on success. The plan tracks `paidCount` and completes when all installments succeed.

### 7.8 Reconciliation

`runReconciliation` creates a `ReconciliationRun` and scans:

- Successful non-internal, non-funding payments without a provider transaction → `MISSING_PROVIDER_CONFIRMATION`.
- Internal success but provider failure → `INTERNAL_SUCCESS_PROVIDER_FAILED`.
- Provider success but no internal success → `PROVIDER_SUCCESS_INTERNAL_MISSING`.
- Duplicate provider events → `DUPLICATE_EVENT`.
- Amount mismatches → `AMOUNT_MISMATCH`.
- Ledger imbalance → `UNBALANCED_LEDGER`.
- Missing ledger posting → `MISSING_LEDGER`.

Issues carry severity and status (`OPEN`, `RESOLVED`, `FALSE_POSITIVE`). Simulated funding is explicitly excluded from provider-confirmation checks by design. Admins can inspect and resolve issues from the admin dashboard.

### 7.9 Time Travel Simulator

All domain code reads time from `clock.now()`, backed by the `SimulationState` singleton:

| Field | Effect |
| --- | --- |
| `simulatedNow` | Overrides wall-clock time for every service and the scheduler |
| `offsetMs` | Alternative offset mode |
| `providerDown` | Mock adapter returns `PROVIDER_UNAVAILABLE` |
| `forceInsufficientFunds` | Forces reservation failure paths |
| `pauseWorker` | Scheduler ticks are skipped and logged |
| `allowSelfApproval` | Relaxes the bulk self-approval guard for demos |

The simulator UI calls `/api/dev/*` (ADMIN + non-production only) to advance days/weeks/months, trigger a real scheduler tick, replay webhooks, top up wallets, retry payments, inspect execution logs and assert ledger balance. It exercises the same services as production paths — no fake success responses.

---

## 8. Ledger design and invariants

### Chart of accounts

| Account | Type | Meaning |
| --- | --- | --- |
| `CASH:OPERATIONS` | ASSET | Platform cash (simulated) |
| `LIABILITY:AVAILABLE:{walletId}` | LIABILITY | Spendable balance owed to the wallet owner |
| `LIABILITY:RESERVED:{walletId}` | LIABILITY | Committed balance for pending payments |
| `REVENUE:FEES` | INCOME | Fees earned |

### Posting recipes

| Operation | Debit | Credit |
| --- | --- | --- |
| Wallet funding | `CASH:OPERATIONS` | `LIABILITY:AVAILABLE:{wallet}` |
| Reservation | `LIABILITY:AVAILABLE:{wallet}` | `LIABILITY:RESERVED:{wallet}` |
| Release | `LIABILITY:RESERVED:{wallet}` | `LIABILITY:AVAILABLE:{wallet}` |
| Internal settlement | `LIABILITY:AVAILABLE:{payer}` | `LIABILITY:AVAILABLE:{payee}` + `REVENUE:FEES` |
| External settlement | `LIABILITY:AVAILABLE:{payer}` | `CASH:OPERATIONS` + `REVENUE:FEES` |
| Internal reversal | `LIABILITY:AVAILABLE:{payee}` | `LIABILITY:AVAILABLE:{payer}` + `REVENUE:FEES` |

Settlement is atomic: release of the reservation, the transfer posting, and wallet balance updates happen in one database transaction.

### Invariants enforced in code

1. Debits equal credits for every `LedgerTransaction` (`postTransactionWithin` rejects otherwise).
2. Ledger transaction `reference` is unique; a replay returns the existing transaction.
3. `reserveFunds` checks idempotency **before** the balance check (a replay sees a reduced balance and must still succeed).
4. `releaseReservation` only releases when a matching `RESERVATION` posting exists for the same wallet and the wallet has enough reserved balance. This prevents one payment from consuming another payment's reservation.
5. Releases use `RELEASE:{reservationReference}` so they cannot collide with the original reservation.
6. Settlement requires `reservedBalance >= amount + fee`.
7. `assertLedgerBalanced` recomputes global debits/credits and per-transaction balance; exposed to the simulator and reconciliation.
8. Wallet `availableBalance` / `reservedBalance` are mirrors of ledger state, updated in the same transaction and versioned with `ledgerVersion`.

Full accounting discussion: [`docs/LEDGER.md`](./LEDGER.md).

---

## 9. Idempotency and exactly-once map

| Layer | Key | Unique constraint | Effect of replay |
| --- | --- | --- | --- |
| Payment record | generated `transfer:{reference}` or caller key (`bulk:{itemId}`) | `Payment.idempotencyKey` | Duplicate insert is rejected; the bulk/scheduled paths use deterministic keys |
| Payment execution | payment status + settlement reference | `Payment` status + `LedgerTransaction.reference` | `executePayment` returns early for terminal success states |
| Schedule occurrence | `${scheduleId}:${index}:${scheduledForMs}` | `ScheduleOccurrence.idempotencyKey` | `createMany skipDuplicates` ignores it |
| Occurrence → payment | one payment per occurrence | `Payment.occurrenceId` unique | Second worker finds the existing payment |
| Reservation | `RESERVE:OCC:{occurrenceId}` or `RESERVE:{paymentReference}` | `LedgerTransaction.reference` | Returns existing transaction |
| Release | `RELEASE:{reservationReference}` | `LedgerTransaction.reference` | No-op |
| Internal settlement | `SETTLE:{reference}` | `LedgerTransaction.reference` | Returns existing transaction |
| External settlement | `SETTLE:{reference}` | `LedgerTransaction.reference` | Returns existing transaction |
| Reversal | `REVERSAL:{reference}` | `LedgerTransaction.reference` | Returns existing transaction |
| Provider call | `idempotencyKey` | `ProviderTransaction.idempotencyKey` | Adapter/provider receives the same key |
| Bulk item | `bulk:{itemId}` | `Payment.idempotencyKey` | Item cannot pay twice; batch status also blocks repeat approval |
| Webhook | `(provider, eventId)` | `WebhookEvent @@unique` | Duplicate recorded once, no side effects |

**Boundary of the guarantee:** the platform provides *effectively-once* execution. If a provider call succeeds but the process crashes before persisting the result, the retry uses the same provider idempotency key; the ledger settlement is also idempotent, so the final state is consistent. Providers must honor the idempotency key — the mock adapter and the configured test adapters do. Ad-hoc immediate transfers intentionally create a new payment per HTTP request; duplicate *intent* protection for user-facing retries relies on the payment ID and UI flow rather than a client-supplied request key.

---

## 10. Security architecture

### Authentication

- Passwords and transaction PINs are hashed with bcrypt (cost 10).
- Login issues a JWT signed with `JWT_SECRET`, delivered as an **httpOnly** cookie (`spp_token`) with `SameSite=Lax`; the `Secure` flag is controlled by `COOKIE_SECURE`. Bearer tokens are accepted for tests/tools.
- Email verification and password-reset tokens are random, stored only as SHA-256 hashes, and expire.
- Suspended or deleted users are rejected on every request by `requireAuth`, which re-reads the user from the database.

### Authorization

| Boundary | Mechanism |
| --- | --- |
| Global role | `requireRole('ADMIN')` etc. on admin/dev routes |
| Business scope | `requireBusinessRole(...)` and per-route membership lookups |
| Resource ownership | Every schedule/beneficiary/wallet query filters by `req.user.id` |
| Bulk approval | Membership + creator/submitter checks + self-approval prevention + unique approval |
| Payee access | Payee routes only expose payments where the user is payee |
| Simulator | ADMIN role **and** `NODE_ENV !== 'production'` |

### Transport and edge hardening

- `helmet()` security headers; `x-powered-by` disabled.
- CORS restricted to the configured `WEB_BASE_URL` allowlist with credentials.
- Global rate limit: 300 requests/min per IP (10,000 in tests), skipped for webhook paths so provider retries are not throttled.
- JSON body limit 3 MB (bulk CSV/import bounded separately to 1,000 rows).
- Zod validation on every mutating route; centralized error mapping returns stable codes without leaking internals.
- Webhook signatures verified with timing-safe comparison over the raw body.

### Money-specific controls

- Transaction PIN required for transfers; PIN verification recorded with a timestamp.
- Per-user transaction limits (`TransactionLimit`).
- Beneficiary verification required before scheduling.
- Beneficiary snapshot stored on schedules/payments so later edits cannot change an in-flight payment's destination.
- Self-approval blocked by default for bulk batches.

### Secrets

`JWT_SECRET`, webhook secrets, database URL and optional provider test keys come from environment variables (`backend/src/config.ts`, validated with Zod). `.env` is git-ignored. Production deployments must override all development defaults.

### Known security limitations (documented, not hidden)

- No CSRF token: cookie auth relies on `SameSite` and CORS allowlisting. A production deployment should add CSRF protection or use same-site hosting.
- No MFA, device binding or anomaly detection.
- In-process rate limiting is per instance; a multi-instance deployment needs a shared store.
- `npm audit` reports dependency advisories that were not remediated in this build.

---

## 11. API design

- REST under `/api`, JSON envelope `{ success, data, meta? }` or `{ success: false, error: { code, message, details? } }`.
- Pagination: `page`, `pageSize` with `paginate` metadata.
- Idempotent creation endpoints accept an idempotency key.
- BigInt values are serialized as strings.
- Routers: auth, wallet, transfers, schedules, installments, beneficiaries, bulk-payments, transactions, payee, admin, notifications, dev, webhooks.
- `/health` returns `{ success: true, status: 'ok', simulated: true }`.
- In production builds the API serves `dist/web` with SPA fallback.

See `README.md` for the selected endpoint list and demo accounts.

---

## 12. Deployment topology

```mermaid
flowchart TB
    subgraph Docker["docker-compose"]
        WEB["api container<br/>node dist-api/server.js<br/>serves dist/web + /api + scheduler"]
        PG[("postgres:16<br/>volume pgdata")]
        RD[("redis:7<br/>optional")]
    end

    Browser["Browser"] -->|":4000"| WEB
    WEB --> PG
    WEB -. "USE_BULLMQ=true" .-> RD
    WEB -->|"test-mode HTTPS"| Providers["Paystack / Flutterwave test APIs"]
    Providers -->|"webhooks"| WEB
```

- One API image builds the backend and the SPA; Express serves both.
- PostgreSQL is the only required dependency. Redis is optional and only triggers scheduler ticks.
- Scale-out: multiple API replicas can run safely because the scheduler claim is `FOR UPDATE SKIP LOCKED` and the lease/idempotency model tolerates concurrency. Each replica runs its own poller; the database serializes claims. A dedicated worker deployment is possible by disabling the HTTP listener in a future split.
- Migrations: `prisma db push`/`prisma migrate` are run in deployment tooling; the app seeds ledger accounts on boot (`seedLedgerAccounts`).
- Local development uses `embedded-postgres` on `127.0.0.1:55432` to avoid requiring Docker.

---

## 13. Failure modes and recovery

| Failure | Impact | Recovery |
| --- | --- | --- |
| Worker crashes after claim | Occurrence stuck in `CLAIMED`/`PROCESSING` | Lease expires; next tick resets to `PENDING` or `SUCCESS` |
| Worker crashes after provider success, before DB update | Payment/occurrence stale | Same provider idempotency key on retry; ledger settlement idempotent |
| Duplicate scheduler tick / multiple workers | Possible duplicate work | `SKIP LOCKED` claim + unique occurrence payment + idempotent ledger |
| Duplicate webhook | Double credit risk | `(provider, eventId)` unique + idempotent settlement |
| Insufficient balance at execution | Occurrence cannot settle | Reservation fails, schedule moves to `PENDING`, top-up reminder; retry after funding |
| Provider outage | Payment fails | Reservation released, exponential backoff retry up to max attempts |
| Ledger imbalance / missing posting | Integrity breach | Reconciliation flags issue; simulator `/ledger-check` fails loudly |
| BullMQ/Redis unavailable | No queue trigger | Logs warning and continues with DB-backed `setInterval` poller |
| API restart | In-flight work | DB state + leases recover; no in-memory job state is authoritative |
| Cross-payment reservation bug | Wrong wallet debited | Guard requires matching reservation for the same wallet (regression-tested) |

---

## 14. Observability and operations

- **`ExecutionLog`**: scheduler ticks, claims, lease recovery, simulated time changes, API shutdown.
- **`AuditLog`**: user/system actions with actor, entity and metadata.
- **`WebhookEvent`**: every inbound event, processing status and payload.
- **`ReconciliationRun` / `ReconciliationRecord`**: integrity issues and resolution status.
- **`Notification`**: user-facing events (payment upcoming/success/failure, bulk approval, top-up reminders).
- **Health**: `GET /health`; **ledger check**: `GET /api/dev/ledger-check`; **logs**: `GET /api/dev/logs`.
- Local scripts: `scripts/smoke.ps1`, `scripts/start-all.ps1`, `scripts/verify-scheduler-log.ps1`, `scripts/wait-for-db.ts`.
- Test report: [`docs/TEST_REPORT.md`](./TEST_REPORT.md).

For production, the natural next step is structured JSON logs, Prometheus metrics (tick latency, claim counts, settlement failures, reconciliation issues), and alerting on unbalanced ledger or stuck leases.

---

## 15. Performance and scalability

- Indexes support schedule/occurrence due queries, payment lookups, ledger references, notifications and approvals.
- Occurrence materialization is bounded by horizon and capped; the scheduler claims in batches (`WORKER_BATCH_SIZE`, default 20).
- Row-level locks are held only inside short financial transactions; transaction `maxWait`/`timeout` are raised to tolerate bursts of idempotent retries.
- Ledger growth is append-only; reporting should use aggregate queries or a read model rather than scanning entries per request.
- Horizontal API scaling is safe for the scheduler because claims are database-serialized. The HTTP tier is stateless apart from the cookie.
- Bulk approval currently executes items synchronously inside the approval request. For very large batches this should move to a queued job; the per-item idempotency keys already make that refactor safe.

---

## 16. Trade-offs and deliberate choices

| Choice | Benefit | Cost / limitation |
| --- | --- | --- |
| Modular monolith | Simple transactions, one deployable, easy local run | Independent scaling of API vs worker requires a future split |
| DB-backed scheduler | No Redis dependency; leases + idempotency make it robust | Polling latency (`WORKER_POLL_MS`) and DB load at very high scale |
| Reserve-at-creation for first occurrence | Guarantees funds for the next run | Holds funds earlier than strictly necessary |
| Simulated providers | Deterministic tests and safe demos | No real rail behavior (real latency, partial failures, chargebacks) |
| Synchronous bulk execution | Simple, immediately consistent UX | Long request for large batches |
| Cookie JWT without CSRF tokens | Simple SPA auth | Needs CSRF hardening for a real deployment |
| Append-only ledger with mirrored balances | Fast reads + auditable source of truth | Two representations must be updated atomically (enforced) |

---

## 17. Code map

| Concern | Location |
| --- | --- |
| Express app, middleware, route mounting, SPA serving | `backend/src/app.ts` |
| Process bootstrap + shutdown | `backend/src/server.ts` |
| Config validation | `backend/src/config.ts` |
| Prisma client | `backend/src/db.ts` |
| Auth, JWT, bcrypt, PIN, RBAC | `backend/src/auth/*` |
| Money parsing | `backend/src/lib/money.ts` |
| Recurrence/backoff | `backend/src/lib/time.ts` |
| Clock + simulator state | `backend/src/clock.ts` |
| Ledger postings and invariants | `backend/src/ledger/service.ts` |
| Transfers, funding, retries, settlement | `backend/src/payments/service.ts` |
| Schedule creation + materialization | `backend/src/scheduling/service.ts` |
| Scheduler tick, claim, lease recovery, BullMQ adapter | `backend/src/scheduling/worker.ts` |
| Provider adapters | `backend/src/providers/index.ts` |
| Webhook verification/dedupe/settlement | `backend/src/providers/webhooks.ts` |
| Reconciliation | `backend/src/reconciliation/service.ts` |
| Notifications + execution log | `backend/src/notifications/service.ts` |
| Installments | `backend/src/installments/routes.ts` |
| Bulk payments | `backend/src/bulk/routes.ts` |
| Admin/payee/dev APIs | `backend/src/routes/*` |
| Schema | `prisma/schema.prisma` |
| Demo seed | `prisma/seed.ts` |
| Frontend routes | `frontend/src/App.tsx` |
| API client | `frontend/src/lib/api.ts` |
| Time Travel UI | `frontend/src/pages/TimeTravelPage.tsx` |
| Unit + integration tests | `tests/unit`, `tests/integration` |
| Ledger write-up | `docs/LEDGER.md` |
| Test results | `docs/TEST_REPORT.md` |
| Requirement checklist | `docs/CHECKLIST.md` |
| Deployment | `docker-compose.yml`, `Dockerfile` |

---

## Appendix A — Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Test/production behavior, dev route gating |
| `PORT` | `4000` | API port |
| `DATABASE_URL` | local Postgres | Prisma connection |
| `JWT_SECRET` | dev default | JWT signing (must override in production) |
| `JWT_EXPIRES_IN` | `7d` | Session lifetime |
| `COOKIE_NAME` | `spp_token` | Auth cookie name |
| `COOKIE_SECURE` | `false` | Secure cookie flag |
| `WEBHOOK_SECRET_PAYSTACK` | dev default | HMAC secret |
| `WEBHOOK_SECRET_FLUTTERWAVE` | dev default | HMAC secret |
| `REDIS_URL` | `redis://localhost:6379` | Optional BullMQ connection |
| `USE_BULLMQ` | `false` | Enable BullMQ trigger adapter |
| `WORKER_POLL_MS` | `1000` | Scheduler poll interval |
| `WORKER_BATCH_SIZE` | `20` | Occurrences claimed per tick |
| `LEASE_SECONDS` | `60` | Claim lease duration |
| `CLOCK_LOOKAHEAD_HOURS` | `48` | Occurrence materialization horizon |
| `MAX_RETRIES` | `3` | Payment/occurrence retry ceiling |
| `FEE_PERCENT` | `0` | Percentage fee (basis-point-safe integer math) |
| `WEB_BASE_URL` | `http://localhost:5173` | CORS allowlist (comma-separated) |

## Appendix B — Test coverage map

| Requirement | Test |
| --- | --- |
| Crash recovery / stale lease | `tests/integration/scheduling.test.ts` |
| Webhook replay ×10 | `tests/integration/webhooks.test.ts` |
| Concurrent wallet transactions | `tests/integration/wallet-ledger.test.ts` |
| Insufficient balance + retry after top-up | `tests/integration/payments.test.ts` |
| Monthly recurrence, month-end, leap years | `tests/unit/time.test.ts` |
| Bulk approval + self-approval guard | `tests/integration/bulk-approval.test.ts` |
| 500-payment reconciliation | `tests/integration/reconciliation.test.ts` |
| Money parsing | `tests/unit/money.test.ts` |
| Webhook signatures | `tests/unit/webhook-signature.test.ts` |

Latest result: **34/34 tests passing** across 9 files (see `docs/TEST_REPORT.md`).
