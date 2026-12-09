# System Design & Architecture

The canonical, project-attached system design document lives at the repository root:

- [`SYSTEM_DESIGN_AND_ARCHITECTURE.md`](../SYSTEM_DESIGN_AND_ARCHITECTURE.md)

It covers the C4 context/container views, backend components, data model, core payment/scheduling/webhook/reconciliation flows, ledger invariants, idempotency guarantees, security boundaries, deployment topology, failure recovery, trade-offs, environment variables and the test coverage map.

Companion documents:

- [`README.md`](../README.md) — setup, demo accounts, commands and API surface
- [`LEDGER.md`](./LEDGER.md) — accounting model and exactly-once design
- [`TEST_REPORT.md`](./TEST_REPORT.md) — latest test results
- [`CHECKLIST.md`](./CHECKLIST.md) — requirement coverage
