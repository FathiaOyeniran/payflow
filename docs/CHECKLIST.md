# Requirement checklist

## Stack

- [x] React + TypeScript + Vite + Tailwind + shadcn-style UI + Lucide
- [x] React Router, TanStack Query, React Hook Form, Zod, Recharts
- [x] Node/Express/TypeScript REST API
- [x] Prisma + PostgreSQL
- [x] BullMQ/Redis optional (`USE_BULLMQ`; database-backed worker is primary)
- [x] JWT HTTP-only cookies, bcrypt, RBAC, transaction PIN, rate limiting
- [x] Integer minor units (kobo) for every monetary value

## Roles and dashboards

- [x] PAYER — wallet, transfers, schedules, installments, bulk imports, transactions
- [x] PAYEE — incoming payments desk
- [x] APPROVER — bulk approval queue
- [x] ADMIN — dashboard, users, reconciliation, failed payments, audit log, ledger check

## Critical financial logic

- [x] Exactly-once transfer execution via idempotency keys and reference-keyed ledger postings
- [x] Idempotent signed webhooks with replay detection (x10 tested)
- [x] Balanced double-entry ledger with wallet/ledger invariant checks
- [x] Reconciliation with persisted runs and resolvable issues
- [x] Deterministic recurrence in configured timezone (month-end, leap year, last Friday, custom weekdays)
- [x] Retry/backoff, failure state, top-up recovery and manual retry limits
- [x] Beneficiary snapshots on schedules/payments
- [x] Approval workflow with submit → approve/reject → execute and self-approval prevention

## Demo and simulator

- [x] Five seeded demo accounts with funded wallets, beneficiaries, schedules, installments and a pending payroll batch
- [x] Developer time-travel simulator calling real services (clock, scheduler, retries, webhooks, ledger, top-up, failure flags)
- [x] Simulated provider adapters; no real money flows

## Tests

- [x] Crash recovery of a stale claimed occurrence
- [x] Webhook replay x10 (direct + HTTP)
- [x] Concurrent wallet transactions (25 fundings, 20 reservations/releases, one application each)
- [x] Insufficient balance + retry after top-up without double debit
- [x] Monthly recurrence / leap year
- [x] Bulk approval
- [x] 500-payment reconciliation

## Deliverables

- [x] README with setup, demo accounts, API surface and verification commands
- [x] Ledger design write-up (`docs/LEDGER.md`)
- [x] Test report (`docs/TEST_REPORT.md`)
- [x] This checklist
- [x] `docker-compose.yml` with PostgreSQL, Redis and API
- [x] End-to-end smoke script (`scripts/smoke.ps1`)
- [x] Live scheduler/idempotency log check (`scripts/verify-scheduler-log.ps1`)

## Verification status

- [x] Backend TypeScript compile clean
- [x] Frontend TypeScript compile clean
- [x] Backend build clean
- [x] Frontend production build clean
- [x] 34/34 automated tests passing
- [x] End-to-end smoke test passing against seeded demo data
