# Work Graph - Testing Strategy

## Test layers

### Unit

Vitest covers:

- graph cycle detection
- readiness computation
- descendant invalidation
- critical path and traversal
- per-node platform/model resolution
- reviewer separation
- column policy validation
- transition validation
- workflow brief compilation
- retry classification and allowed retry strategies
- provider event parsers
- redaction and path containment

### Integration

Integration tests cover:

- SQLite migrations
- transactional node and edge mutations
- run leases
- queue claiming
- retry creation and one-active-run enforcement
- SSE replay
- slow-consumer backpressure
- local token and Origin checks
- workspace creation and cleanup
- interaction binding
- run recovery after simulated process death

### Component

Testing Library covers:

- board column rendering
- node card states
- inspector tabs
- run composer
- approval controls
- capability-based control disabling
- per-node platform/model selectors
- reviewer assignment and status
- retry dialog and disabled-option reasons
- maximum-visibility card and graph metadata

### End-to-end

Playwright covers:

- create graph
- move node through a valid transition
- switch board and graph views
- inspect live run events
- answer a question
- approve or reject an action
- configure different platforms and models for two nodes
- assign a reviewer separately from the orchestrator
- retry a failed run with the same or changed configuration
- recover from a provider failure
- remain responsive while synthetic events stream

## Provider test policy

Use fake providers for deterministic tests.

Live Hermes and Claude Code smoke tests require:

- explicit authorization
- scratch workspace
- bounded turns
- no external writes
- no real user data
- recorded provider version
- captured terminal evidence

Never make the default test suite depend on live provider credentials.

## Required assertions

A test must assert behavior, not only that a function returned.

Examples:

- A blocking edge keeps the target out of ready.
- Removing the edge promotes the target exactly once.
- Reopening a parent invalidates dependent completed work.
- A worker cannot approve its own transition.
- The orchestrator cannot satisfy a required reviewer role.
- Two nodes can use different platforms and models concurrently.
- A platform/model change applies only to a future run.
- An invalid transition leaves durable state unchanged.
- SSE replay returns missed events in order.
- A provider parse failure closes only the affected run.
- A path traversal artifact request is rejected.
- A retry preserves history and cannot create a second active run.

## Security tests

- Loopback bind configuration.
- Missing local token returns 401.
- Wrong Origin on mutation is rejected.
- Worker cannot mutate another run.
- Orchestrator cannot edit policy or act as reviewer.
- Retry cannot bypass approval or reviewer separation.
- Provider output cannot execute policy changes.
- Secrets are redacted from events.
- Artifact paths cannot escape the board root.

## Verification commands

Future commands:

    pnpm test
    pnpm typecheck
    pnpm lint
    pnpm check
    pnpm exec playwright test

A green result must name the command, test count, and revision. A run with zero tests is inconclusive.

## Performance and UX gates

Required checks:

- Synthetic assistant deltas do not rerender unrelated cards.
- Event list DOM size stays bounded through virtualization.
- Board interaction stays under the agreed latency budget during streaming.
- Slow SSE consumers do not exhaust memory or block other clients.
- Engine health remains responsive during concurrent provider bursts.
- A waiting question is answerable from the board in at most two actions.
- A failed run always exposes retry choices or a non-retriable reason.
- Platform, model, reviewer, and retry state are visible without reconstructing history.

## Definition of tested

A feature is tested only when:

1. Unit or integration tests cover the core contract.
2. The relevant UI flow is exercised when the feature is user-visible.
3. Provider adapters have fixture tests.
4. Live provider behavior is either exercised with authorization or explicitly marked unverified.
5. Typecheck passes for TypeScript changes.
6. Performance and UX gates pass for user-visible realtime features.

## Current status

Every layer named here runs. The root gate is `pnpm check` (lint, format check,
typecheck, Vitest) over 114 files and 2,201 tests; `pnpm e2e` runs the 12 Playwright
specs against the built app; `pnpm walk:ux` walks the UX acceptance map and writes
`docs/ux-acceptance-walk.md`; `pnpm perf` runs the measured budgets; and the two live
gates (`pnpm live:providers`, `pnpm live:dialog`) drive the installed CLIs and are run
behind operator authorization, with each run recorded in `PROGRESS.md`.
