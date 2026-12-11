# Work Graph - Roadmap

## Status

Accepted direction, implemented across phases 1–9 and verified in this checkout (`PROGRESS.md`). Hermes board import/export was explicitly removed from the roadmap.

## Phase 1 - Graph and workflow core

Deliver:

- SQLite schema and migrations.
- Node, edge, column, run, event, interaction, artifact, and workspace repositories.
- Per-node platform, model, reviewer, and retry policy fields.
- Typed graph validation.
- Readiness and cycle detection.
- Descendant invalidation.
- Column policy schema and versioning.
- Transition validation pipeline.
- Retry classification.
- Default column template.

Exit criteria:

- Graph invariants have deterministic tests.
- Invalid transitions leave state unchanged.
- Reviewer separation and retry classification are deterministic.
- No UI or provider code is required to prove the core.

## Phase 2 - Board and graph projections

Deliver:

- Next.js application shell.
- Board view with dnd-kit.
- Graph view with React Flow and ELK.
- Shared selection and inspector.
- Per-node platform/model and reviewer selectors.
- Maximum-visibility cards, graph nodes, and column summaries.
- Node and edge mutation APIs.
- Basic token-based styling from the design plan.

Exit criteria:

- One canonical graph renders in both views.
- A valid column move updates both views.
- An invalid move is rejected with a visible reason.
- Platform, model, reviewer, and retry state are visible without opening each node.

## Phase 3 - SSE and run supervisor

Deliver:

- Durable event store.
- SSE endpoint with replay.
- Bounded queues and backpressure.
- Database-backed queue and leases.
- Run lifecycle state machine.
- Retry engine and retry API.
- Workspace creation and cleanup.
- Crash and orphan reconciliation.
- Fake provider adapter for tests.

Exit criteria:

- Events stream live and replay after reconnect.
- A simulated provider crash does not corrupt graph state.
- A run cannot be claimed twice.
- A slow consumer cannot exhaust memory.
- Retry preserves history and cannot create a second active run.

## Phase 4 - Hermes adapter

Deliver:

- Hermes profile discovery.
- Model discovery and selection.
- Supported Hermes execution integration.
- Live event normalization.
- Capability detection.
- Interrupt, retry, and resume or continuation behavior.
- Hermes-specific verification runbook.

Exit criteria:

- A bounded Hermes scratch task streams live activity.
- Terminal result is proven from provider evidence.
- The selected model is recorded on the run.
- Retry can keep or change the Hermes model.
- No Hermes Kanban database is opened for writing.
- Reduced interactivity is labeled when the public surface cannot steer mid-run.

## Phase 5 - Card inspector and run console

Deliver:

- Node inspector tabs.
- Live activity timeline.
- Platform/model and reviewer visibility.
- Run composer and controls.
- Retry controls, history, and non-retriable reasons.
- Artifact display.
- Usage and diagnostics.
- Capability-aware controls.

Exit criteria:

- A user can supervise a live run from the card.
- Long event streams remain responsive.
- Controls reflect actual provider capabilities.

## Phase 6 - Human interaction loop

Deliver:

- Question interactions.
- Approval interactions.
- Separate reviewer assignment and review run.
- Waiting states.
- Human answer, approve, and reject flows.
- Same-session resume where supported.
- Continuation run and handoff packet where required.
- Attention inbox.

Exit criteria:

- A worker asks a question without losing its logical run.
- The human answers from the card.
- The worker continues with the answer in context.
- A separate reviewer can approve or request changes.
- A worker or orchestrator cannot self-approve.

## Phase 7 - Claude Code adapter

Deliver:

- Claude Code stream-json process.
- Model discovery and selection.
- Bidirectional input.
- Session persistence and resume.
- Tool permission profiles.
- Retry and continuation behavior.
- Usage and cost normalization.

Exit criteria:

- The same graph, reviewer, retry, and interaction flow works with Claude Code.
- Provider-specific formats do not leak into UI contracts.
- Permission denial is surfaced and audited.

## Phase 8 - Hardening

Deliver:

- Security regression suite.
- Failure injection.
- Redaction checks.
- UI and backend performance validation.
- Slow-consumer and backpressure validation.
- UX acceptance checks for visibility, questions, failures, reviews, and retries.
- Recovery documentation.
- Dependency and adapter version checks.

Exit criteria:

- High-risk actions cannot bypass approval.
- Engine restart reconciles durable runs.
- No secrets appear in normalized events.
- Performance budgets and UX acceptance criteria pass.
- Core checks pass with named counts and revision.

## Phase 9 - Optional Tauri shell

Deliver:

- Native desktop window.
- Engine daemon lifecycle.
- OS notifications.
- Local packaging.

Exit criteria:

- The native shell starts the same web UI and engine.
- Core graph, workflow, and adapter contracts remain unchanged.

## Explicitly removed

- Hermes board import.
- Hermes board export.
- Two-way Hermes Kanban synchronization.
- Direct Hermes SQLite integration.
