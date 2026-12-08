# Test report

Date: 2026-12-01 · Environment: Node 24.15.0, embedded PostgreSQL 19 (`127.0.0.1:55432`), schema `payroll_test_run`, Vitest 3.2.7.

## Summary

| Suite | Files | Tests | Result | Duration |
| --- | --- | --- | --- | --- |
| Unit | 3 | 15 | ✅ all passed | ~0.4s |
| Integration | 6 | 19 | ✅ all passed | ~54s |
| **Total** | **9** | **34** | **✅ 34 passed / 0 failed** | **57.93s** |

Command: `npm test` (the `pretest` hook force-resets the isolated `payroll_test_run` schema first).

## Unit tests

| File | Coverage |
| --- | --- |
| `tests/unit/money.test.ts` | Parsing naira strings into exact kobo, rejecting negative/malformed amounts, precision when summing 10,000 large values, formatting/serialization. |
| `tests/unit/time.test.ts` | Month-end clamping without drift, leap-day schedules across non-leap years, deterministic last-Friday, custom weekdays with interval, horizon/end-date/cap, strictly-later next execution, timezone midnight, exponential retry backoff. |
| `tests/unit/webhook-signature.test.ts` | Mock HMAC, tampered bodies, missing headers, Paystack SHA-512 and Flutterwave SHA-256/verification-hash headers. |

## Integration tests

| File | Coverage |
| --- | --- |
| `tests/integration/wallet-ledger.test.ts` | 25 concurrent fundings with one reference applied once; 20 concurrent reservations/releases applied once; **regression: a failed payment cannot release another payment's reservation**; insufficient-balance rejection; unbalanced posting rejected and balanced posting deduplicated. |
| `tests/integration/payments.test.ts` | Internal transfer settles once and is idempotent on replay; insufficient balance → top-up → retry after backoff without double debit; only one of two concurrent over-budget transfers succeeds; beneficiary edits after creation do not redirect a payment. |
| `tests/integration/scheduling.test.ts` | All due occurrences execute once after time travel; concurrent/repeated materialization is idempotent; stale `CLAIMED` occurrence from a crashed worker is recovered without double payment; `pauseWorker` flag skips the scheduler. |
| `tests/integration/webhooks.test.ts` | Ten replays of one provider event processed exactly once; ten signed HTTP webhooks deduplicated with balanced ledger; invalid signature rejected with 401. |
| `tests/integration/bulk-approval.test.ts` | Self-approval blocked, approver approval executes two items exactly once, replay rejected, approval/notification recorded, balances and ledger correct; early approval rejected and a rejected batch executes no payments. |
| `tests/integration/reconciliation.test.ts` | **500 successful payments** reconciled with zero issues and a balanced ledger; deliberately corrupted provider amount detected as a critical `AMOUNT_MISMATCH`. |

## Defects found and fixed while testing

1. **Cross-payment reservation release (critical).** `releaseReservation()` did not verify that a reservation existed for the wallet, so a failed payment with no reservation could release another payment's reserved funds. Fixed by deriving a distinct `RELEASE:{reservationReference}` idempotency key and requiring a matching `RESERVATION` posting on the same wallet. Regression test added.
2. **Idempotency ordering (critical).** `reserveFunds()` checked the balance before checking the reference, so replayed reservations could spuriously fail after the first reduced the balance. Order reversed.
3. **Funding false positives.** Simulated wallet top-ups have no provider confirmation by design; reconciliation now excludes `FUNDING` payments from that warning.
4. **Transaction pool/timeouts.** Added explicit Prisma `maxWait`/`timeout` and higher test pool limits so concurrent wallet mutations complete reliably.
5. **Money parsing.** Negative string amounts are now rejected consistently with numeric inputs.
6. **Noisy duplicate occurrence inserts.** `materializeOccurrences()` issued one failing `INSERT` per existing occurrence on every scheduler tick. It now uses `createMany({ skipDuplicates: true })`, so regeneration and concurrent ticks are idempotent without per-row unique-constraint errors. Regression test added.
7. **Bulk payments blank page.** The frontend called `/api/bulk`, which fell through to the SPA fallback and returned HTML instead of JSON, crashing the page at `batches.filter()`. The frontend now uses the mounted `/api/bulk-payments` routes. Verified in the browser: list, summary totals and batch detail dialog all render without console errors.

## End-to-end smoke test

`powershell -ExecutionPolicy Bypass -File scripts/smoke.ps1` against the seeded demo database:

```
[ok] health
[ok] login payer / admin / approver
[ok] wallet funding
[ok] immediate transfer: SUCCESS
[ok] schedule creation
[ok] notifications
[ok] time travel (+3 days) and scheduler: claimed=2
[ok] ledger balanced=True, discrepancies=0
[ok] reconciliation total=0, ledgerBalanced=True
[ok] bulk approval processed=3
[ok] wallet after: verified=True
```

A second live check starts the API, reseeds the demo database underneath the running scheduler, waits five seconds of ticks, and asserts the log contains no unique-constraint or scheduler errors: `powershell -ExecutionPolicy Bypass -File scripts/verify-scheduler-log.ps1` — passed.

The built SPA returns HTTP 200 from the API at `/` (`dist/web` served by Express).

## Static checks

- `npx tsc -p backend/tsconfig.json --noEmit` — clean
- `npx tsc -p frontend/tsconfig.json --noEmit` — clean
- `npm run build:api` — clean
- `npm run build:web` — clean (one non-blocking Vite chunk-size warning)

## Known limitations

- Provider integrations are simulated; no live Paystack/Flutterwave calls were made.
- The 500-payment reconciliation test is a correctness test, not a throughput benchmark.
- `npm install` reports 11 dependency audit findings; these were not addressed in this build.
