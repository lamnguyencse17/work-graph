# Phase 3 Plan - SSE and Run Supervisor

## Target

Add the engine runtime boundary over the Phase 1/2 graph: durable event replay, live SSE with bounded consumers, database-backed queued runs and leases, a simulated provider, workspace creation, bounded retry, and crash reconciliation. No real provider process or UI run console yet.

## Progress

- [x] Event broker, bounded subscriber queue, SSE replay, heartbeat, and `Last-Event-ID` batch resume.
- [x] Database queue, atomic leases, renewal, release, expired active-run reclaim, and unstarted-claim requeue.
- [x] Contained workspace creation with durable workspace records.
- [x] HTTP run start and cancellation contracts with immutable executor/retry snapshots.
- [x] Supervisor, simulated provider, retry, and recovery integration.
- [x] Full integration gate, live SSE smoke, correctness/security review, and fixes.

## Decisions

- `starting` means claimed setup, so it may hold a lease but does not require a workspace yet. `running` and later active states require a workspace.
- An expired `starting` claim with no workspace is requeued because provider execution never began. An expired active run becomes `reclaimed`.
- SSE replay is capped at 100 events per connection. A full batch closes cleanly and the client reconnects from the last id.
- Run creation is node-scoped. The engine resolves platform/model/profile and writes the retry policy into the durable `run.queued` event snapshot.

## Steps

1. Event broker and SSE -> verify: replay-before-live ordering, idempotent IDs, heartbeat, bounded slow-consumer eviction, auth/validation, and real HTTP streaming.
2. Queue and leases -> verify: atomic claim, one live run per node, lease renewal, expired-lease reclaim, and terminal-state protection.
3. Supervisor and simulated provider -> verify: queued -> starting -> running -> completed/failed lifecycle, durable events, workspace creation, heartbeat, cancellation, and clean shutdown.
4. Retry and recovery -> verify: policy-bounded retry lineage, non-retriable stop, startup reconciliation, and process-death recovery.
5. Integration and review -> verify: API-driven simulated run streams over SSE, reconnect replay survives, full gate/build/secret scan, focused correctness/security review.

## Boundaries

- `apps/engine` only. Reuse contracts, graph/workflow repositories, and SQLite schema where possible.
- No Hermes or Claude process, no screen scraping, no direct Hermes storage, no team features.
- Provider output is simulated and treated as untrusted data.
- Events commit before broadcast. SSE never polls SQLite for live updates.
- No secret persistence. Workspace paths stay under a configured local root.
- No agent-authored workflow policy changes.

## Safety and performance contracts

- Per-subscriber queue is bounded; slow consumers are disconnected rather than growing memory without limit.
- Event replay is capped per response batch and resumes from the durable cursor.
- Lease claim/renew/reclaim is atomic and ownership-checked.
- Retry is bounded by the immutable `run.queued` policy snapshot and preserves lineage.
- Activation and terminal writes re-check the owner and unexpired lease in the same transaction as lifecycle events. A lost activation lease rolls back `run.started`.
- Cancellation and shutdown bound provider settlement; detached work is fenced from further event publication.
- Crash recovery only reclaims expired leases; it never steals a live lease.

## Verification criteria

- `pnpm check` passes with engine tests included.
- `pnpm build` passes.
- Real Fastify SSE client reconnects with `Last-Event-ID` and receives missed events once.
- Slow-consumer test proves bounded queue behavior.
- Simulated provider run completes with durable lifecycle events.
- Expired lease is reclaimed after simulated process death.
- Retry respects policy and records lineage.
- Gitleaks and `git diff --check` pass.
