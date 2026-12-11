# Phase 3.1 Plan - Thermos Runtime Hardening

## Target

Close the committed Phase 3 thermos findings before Phase 4 builds on the runtime. Scope is `apps/engine` runtime, HTTP, SSE, contracts, tests, and the owning docs. No provider process starts in this phase.

## Baseline

- Branch: `feat/work-graph-implementation`
- Reviewed range: `39bb9ca..94a0ca0`
- Baseline gate: `pnpm check` passed 41 files / 1,334 tests; `pnpm build`, gitleaks, and `git diff --check` passed.
- Thermos correctness finding: provider progress/delta writes are not fenced by the current lease.
- Thermos quality findings: competing lifecycle mutation paths, timeout capacity leak, swallowed queue/settlement errors, duplicated run commands, implicit supervisor state, SSE transport in the event module.

## Progress

- [x] Fence provider event persistence and publication by lease ownership.
- [x] Release capacity when a provider ignores cancellation.
- [x] Centralize queued-run creation/retry and lifecycle transition rules.
- [x] Replace implicit supervisor settlement flags with explicit commands and error reporting.
- [x] Separate SSE transport from the broker and simplify replay handoff.
- [x] Full gate, focused regressions, thermo closure review, and parent adjudication.
- [x] Commit the hardening change (`aa1d094`).
- [x] Begin Phase 4 only after this hardening lands.

## Decisions

- Provider output is untrusted and may be persisted only when the same transaction proves the run is still `running`, owned by this engine, and unexpired.
- A provider that ignores cancellation is detached from scheduler capacity and may remain pending, but it is not retained by a supervisor-owned task set and cannot publish after settlement.
- Queue mutations and `RunRepository` share one canonical transition table. `starting -> queued` is an intentional recovery transition.
- Manual start and automatic retry use one application service that returns durable `{run, event}` results after commit.
- `EventBroker` remains transport-agnostic; SSE framing and subscriber iteration live under HTTP.
- Unexpected database/settlement failures surface through an injected error sink. Invalid queued candidates become durable failed runs rather than silent poison.

## Steps

1. Lease fencing -> verify: stale output after reclaim is absent and the provider is aborted.
2. Timeout capacity -> verify: with `maxConcurrency: 1`, a second run starts after the first hangs and is cancelled.
3. Run commands/lifecycle -> verify: manual and automatic retries share snapshot/lineage behavior; queue transitions match the canonical table.
4. Supervisor settlement -> verify: invalid queue rows fail durably; unexpected errors reach the sink; terminal commands cannot mismatch status/event type.
5. SSE boundary -> verify: replay/live ordering, slow-consumer eviction, heartbeat, and reconnect tests still pass.
6. Integration -> verify: `pnpm check`, `pnpm build`, gitleaks, diff check, and two-track thermo re-review pass.

## Closure review and adjudication

The closure-only thermos pass confirmed lease fencing, timeout capacity release, canonical transitions, durable invalid-row handling, shared run commands, explicit terminal commands, and SSE extraction. It found four remaining error/lifetime gaps:

1. A failed terminal settlement marked the item settled before recovery could report the original rejection.
2. A scan containing only invalid rows waited for work instead of immediately rescanning.
3. A `Set<Promise<void>>` retained detached provider tasks forever but had no reader.
4. Shutdown discarded `Promise.allSettled` rejections.

Parent adjudication after the second review pass:

- Execution rejection now reports `settle_run` when settlement already finished, otherwise `execute_run`; failed settlement attempts report `settle_run`.
- Durable invalid-row failure returns progress, causing an immediate queue rescan.
- The unread task set and its writes were removed.
- Shutdown reports each rejected operation with its run id while preserving the bounded wait.

Focused verification: `runtime-supervisor.test.ts` passed 25/25, including two-invalid-then-valid scheduling and settlement-failure tests. Repository gate: `pnpm check` passed 42 files / 1,340 tests with all typechecks, lint, and formatting; `pnpm build` passed; source-only gitleaks passed; `git diff --check` passed. Per the bounded-review rule, the parent adjudicated these exact closure findings instead of dispatching a third broad review.

## Boundaries

- No Hermes/Claude process, browser, network call, or real user data.
- No schema expansion unless a verified invariant requires it.
- No push or PR.
