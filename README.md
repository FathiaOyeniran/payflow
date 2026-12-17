# Scheduled Payments & Transfers Platform

A full-stack, simulation-first payments platform with deterministic scheduling, a balanced double-entry ledger, approvals, reconciliation, notifications, role-based dashboards, and a developer time-travel simulator.

> **No real money moves.** All provider integrations are test/simulated adapters. `MOCK` is the default; Paystack/Flutterwave adapters fall back to deterministic simulation unless test keys are explicitly configured.

## Features

- **Wallet & transfers** — integer kobo amounts, transaction PIN, limits, beneficiary snapshots, retries with exponential backoff, idempotent execution.
- **Scheduling** — daily, weekly, monthly, last-Friday and custom-weekday recurrence in the payer's timezone; month-end clamping; leap-year safe; crash recovery via expiring leases; first occurrence reservation.
- **Installments** — plan generation with per-installment occurrences and receipts.
- **Bulk payroll** — CSV/manual import, validation, submit → approve/reject → execute workflow, self-approval prevention, per-item idempotency.
- **Double-entry ledger** — funding, reservation, release, internal/external settlement, fees and reversals; every posting is balanced and reference-idempotent; wallet balances are always derived from and checked against the ledger.
- **Webhooks** — HMAC signature verification (Paystack SHA-512, Flutterwave SHA-256), replay-safe event processing, provider status reconciliation.
- **Reconciliation** — detects missing confirmations, amount mismatches, internal/provider state conflicts, duplicate events and ledger imbalance; issues can be resolved or marked false positive.
- **RBAC** — PAYER, PAYEE, APPROVER, ADMIN; JWT in HTTP-only cookies, bcrypt password/PIN hashing, rate limiting, account suspension.
- **Time travel** — DB-backed injectable clock, advance/reset time, force provider failure or insufficient funds, pause worker, trigger scheduler/retry/webhook replay/ledger check, test top-up.
- **Frontend** — React + TypeScript + Vite + Tailwind + shadcn-style components, React Router, TanStack Query, React Hook Form + Zod, Recharts.

## Architecture

```
frontend/   React SPA (dev proxy :5173 -> API :4000; production build served by API)
backend/    Express REST API, services, workers, providers, ledger
prisma/     Canonical schema + demo seed
scripts/    Embedded Postgres helper, test DB reset, end-to-end smoke test
tests/      Vitest unit + integration suites
dist/web    Built SPA served by Express at http://localhost:4000
```

Key services:

| Area | File |
| --- | --- |
| Money parsing | `backend/src/lib/money.ts` |
| Recurrence engine | `backend/src/lib/time.ts` |
| Injectable clock / simulator state | `backend/src/clock.ts` |
| Ledger postings | `backend/src/ledger/service.ts` |
| Transfer + retry execution | `backend/src/payments/service.ts` |
| Schedule creation/reservation | `backend/src/scheduling/service.ts` |
| Scheduler + lease recovery | `backend/src/scheduling/worker.ts` |
| Webhooks | `backend/src/providers/webhooks.ts` |
| Reconciliation | `backend/src/reconciliation/service.ts` |

The **database is the source of truth** for scheduling. A worker polls due occurrences, claims them with an expiring lease, and reclaims stale claims left by crashed processes. BullMQ is optional (`USE_BULLMQ=true`) and never owns correctness.

## Quick start (local, no Docker)

Requirements: Node.js 22+, npm.

```powershell
$env:NODE_OPTIONS='--dns-result-order=ipv4first'
npm install
Copy-Item .env.example .env   # defaults target the embedded Postgres below
npm run dev:db                 # terminal 1: embedded Postgres on 127.0.0.1:55432
npm run prisma:push            # create schema from prisma/schema.prisma
npm run seed                   # load demo users, wallets, schedules, pending batch
npm run dev:api                # terminal 2: API + built SPA on http://localhost:4000
npm run dev:web                # terminal 3 (optional): Vite dev server on http://localhost:5173
```

Copy `.env.example` to `.env` first (`cp .env.example .env`); by default it points at the embedded Postgres instance on 127.0.0.1:55432. Adjust it for a different database (e.g. Docker Compose on port 5432).

If the embedded database reports a stale shared-memory block after an unclean shutdown, stop lingering `postgres` processes and rerun `npm run dev:db`.

## Quick start (Docker)

```bash
cp .env.example .env   # required: compose reads .env (see warning below)
docker compose up -d --build
docker compose exec api npm run seed
```

Open <http://localhost:4000>. The API serves the built SPA and all `/api/*` routes.

> **Warning:** `.env.example` contains placeholder secrets. Before any real
> (non-demo) use, replace `JWT_SECRET` with a long random value and change
> `WEBHOOK_SECRET_PAYSTACK` / `WEBHOOK_SECRET_FLUTTERWAVE` too — anyone who
> knows the placeholder `JWT_SECRET` can forge login tokens. Compose
> overrides `DATABASE_URL`/`REDIS_URL` to the container hostnames and enables
> BullMQ (`USE_BULLMQ=true`) against the bundled Redis; if Redis becomes
> unreachable the API falls back to the database-backed scheduler instead of
> crashing.

## Demo accounts

Password for all accounts: `Demo1234!` · Transaction PIN: `1234`

| Role | Email |
| --- | --- |
| Payer | `payer@demo.spp.local` |
| Payee | `payee@demo.spp.local` |
| Approver | `approver@demo.spp.local` |
| Admin | `admin@demo.spp.local` |
| Business owner | `business@demo.spp.local` |

The seed creates funded wallets, beneficiaries, active schedules, an installment plan, completed transfers, provider events, notifications, and a pending December payroll batch awaiting approver review.

## Verification commands

```powershell
$env:NODE_OPTIONS='--dns-result-order=ipv4first'
npx tsc -p backend/tsconfig.json --noEmit
npx tsc -p frontend/tsconfig.json --noEmit
npm run build:api
npm run build:web
npm test
powershell -ExecutionPolicy Bypass -File scripts/smoke.ps1
powershell -ExecutionPolicy Bypass -File scripts/verify-scheduler-log.ps1
```

`npm test` resets an isolated schema (`payroll_test_run`) before running; it never touches the demo schema. See `docs/TEST_REPORT.md` for the latest results and `docs/CHECKLIST.md` for requirement coverage.

## API surface (selected)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` | Cookie auth |
| GET | `/api/wallet`, `/api/wallet/balance`, `/api/wallet/statement` | Wallet + ledger statement |
| POST | `/api/wallet/fund` | Simulated top-up |
| POST | `/api/transfers` | Immediate or scheduled transfer (PIN required) |
| POST/GET | `/api/schedules` | Create/list schedules; detail, pause, resume, cancel, edit |
| POST/GET | `/api/installments` | Installment plans |
| POST/GET | `/api/bulk-payments` | Import/list batches; submit, approve, reject |
| GET | `/api/notifications` | User notifications |
| GET/POST | `/api/admin/reconciliation` | Latest run / run reconciliation |
| GET | `/api/admin/ledger-check` | Ledger invariant check |
| GET/POST | `/api/dev/*` | Time travel, scheduler, retries, webhook replay, flags (admin only, non-production) |
| POST | `/api/webhooks/paystack`, `/api/webhooks/flutterwave` | Signed provider webhooks |

## Security notes

- JWT is stored in an HTTP-only cookie; `COOKIE_SECURE` should be `true` behind HTTPS in production.
- Passwords and PINs are bcrypt-hashed (cost 10). PIN is required on transfer creation, never sent to the ledger.
- Beneficiary details are snapshotted on each schedule/payment; later beneficiary edits cannot redirect an existing obligation.
- All webhook bodies are verified by HMAC before processing; invalid signatures are rejected and logged.
- Rate limiting is enabled globally; admin/dev routes require the ADMIN role and time travel is disabled when `NODE_ENV=production`.
- Replace `JWT_SECRET` and webhook secrets with long random values in any deployed environment.

See `docs/LEDGER.md` for the accounting model and exactly-once design.
