# Work Graph - Product Requirements

## Status

Settled product requirements supplied by the user. These refine the plan and do not authorize implementation.

## PR-01 - Per-node platform and model selection

Every node can choose its execution platform and model independently.

Required behavior:

- Platform is `hermes` or `claude`.
- Model is configurable per node.
- A node may override its board or column default executor.
- The selected platform and model are visible on the node card, graph node, inspector, run history, and retry dialog.
- A model or platform change creates a new run. It never silently mutates an active run.
- Retry may keep or change platform and model.

Acceptance criteria:

1. Two nodes on the same board can run on different platforms and models at the same time.
2. The user can change platform and model before starting a node.
3. The UI names the exact platform and model for every historical run.
4. Changing platform or model does not change graph or workflow semantics.

## PR-02 - Reviewer separate from orchestrator

The system supports a dedicated reviewer in addition to the orchestrator.

Required behavior:

- Reviewer is an explicit role, not an implicit orchestrator duty.
- A node may require review through a review edge or an explicit reviewer profile.
- Reviewer platform and model are configurable.
- Reviewer permissions are restricted to inspection, checks, findings, and review decisions.
- The orchestrator cannot approve its own work as reviewer.
- The reviewer cannot rewrite implementation work unless assigned a new worker run.

Acceptance criteria:

1. A node can show orchestrator, worker, and reviewer as separate actors.
2. A review requirement can be satisfied only by a different reviewer run or the human.
3. Changes requested returns work to the recorded implementer with reviewer findings.
4. Reviewer selection is visible before the review run starts.

## PR-03 - Maximum visibility

The UI always exposes the current truth of work and execution.

Required behavior:

- Node cards show state, platform, model, active run, human-attention status, and retry state.
- Graph nodes show the same execution metadata without opening the inspector.
- Board headers show live counts, WIP pressure, waiting items, failures, and retry activity.
- The inspector exposes workflow history, run history, events, artifacts, interactions, and reviewer decisions.
- The run console shows live progress, tool activity, errors, usage, and capability limits.
- Provider differences are visible rather than simulated.
- No important transition, approval, failure, or retry is hidden behind polling or a terminal-only summary.

Acceptance criteria:

1. The user can identify what every active node is doing without opening each card.
2. The user can identify why a node is waiting, failed, blocked, or awaiting review.
3. The user can reach the exact event or interaction that caused the current state.
4. A disconnected UI clearly shows stale or reconnecting status.

## PR-04 - Retry is always available as a decision

Every failed, cancelled, timed-out, or interrupted run exposes retry decisions.

Required behavior:

- Retry controls are always present when a run has ended unsuccessfully.
- Available actions may include:
  - Retry same platform and model.
  - Retry same platform with a different model.
  - Retry on the other platform.
  - Resume from checkpoint when supported.
  - Continue in a new run with a handoff packet.
  - Mark non-retriable and move to blocked or triage.
- Unsupported actions are disabled with a visible reason.
- Retry history is durable and auditable.
- Automatic retry is bounded and visible. It never loops silently.

Acceptance criteria:

1. Every unsuccessful run exposes at least one safe next action or a clear non-retriable reason.
2. Retry preserves node, graph, artifacts, interactions, and prior error context.
3. The UI shows attempt number and previous outcomes.
4. A retry cannot create two active runs for the same node.

## PR-05 - UI performance is a release requirement

Performance is part of correctness, not a later polish task.

Required behavior:

- Live token deltas do not re-render the full board or graph.
- Event subscriptions are scoped by board, node, or run.
- Long event lists are virtualized.
- Graph rendering culls or simplifies offscreen content.
- Heavy panels load on demand.
- Optimistic updates are used only where rollback is safe.
- Core interactions remain responsive during live provider streaming.

Initial targets:

- Node card and column interaction: under 100 ms without network wait.
- Live event display: under 200 ms from engine broadcast under normal local load.
- No full-board rerender per assistant token.
- Core UI remains usable with hundreds of nodes and thousands of events.

Acceptance criteria:

1. A performance test streams synthetic events while the user interacts with the board.
2. The test proves unrelated cards do not rerender per delta.
3. The event list remains bounded in rendered DOM size.
4. The graph remains responsive with the agreed large fixture.

## PR-06 - Backend performance and backpressure are release requirements

The engine must stay responsive while providers stream and multiple runs execute.

Required behavior:

- Provider parsing and file I/O do not block the request loop.
- SSE uses bounded queues and backpressure.
- Event writes are batched where safe without weakening durability.
- Per-provider and global concurrency limits are enforced.
- Slow consumers cannot exhaust memory.
- SQLite reads and writes use indexed access paths for board, run, and event queries.
- Raw streams are written to disk incrementally, not accumulated without bound.

Initial targets:

- Local API reads remain responsive during active streaming.
- Event persistence and broadcast have bounded memory per run.
- A slow SSE client does not delay other clients or provider execution.
- Queue claiming remains correct at the configured concurrency limit.

Acceptance criteria:

1. Load tests cover multiple concurrent fake provider streams.
2. A slow-consumer test proves bounded memory and no event loss after replay.
3. Database query tests cover the expected indexes.
4. Engine health remains responsive during provider output bursts.

## PR-07 - UX is the primary success criterion

The product succeeds only if the user can understand and steer work with low effort.

Required behavior:

- The main board answers: what is happening, what needs me, what failed, and what happens next.
- Human questions and approvals are reachable in two actions or fewer from the board.
- Retry choices explain consequences before execution.
- Platform and model controls use known options, not free-text guessing.
- Empty, loading, stale, waiting, failed, and recovered states are designed explicitly.
- The UI never hides uncertainty behind a generic spinner.
- Keyboard paths exist for critical actions.

Acceptance criteria:

1. A user can answer a waiting question from the board in at most two actions.
2. A user can choose a retry platform and model without reconstructing prior context.
3. Every active or waiting node has a visible next action or a visible reason none exists.
4. Usability testing covers the first graph, first live run, first question, first failure, and first retry.

## Priority order

When requirements conflict:

1. Security and run ownership.
2. Graph and workflow correctness.
3. Live visibility and human control.
4. UI and backend performance.
5. Visual polish.
6. Convenience features.

## Verification status

Every requirement above is implemented and runtime-verified in this checkout: `docs/ux-acceptance.md` names the case that proves each one, and `PROGRESS.md` records the gates it ran under.
