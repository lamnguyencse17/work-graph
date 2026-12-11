# Work Graph - Architecture

## Architecture statement

Work Graph is a local modular monolith with two processes:

- Next.js web process for UI and lightweight BFF routes.
- Fastify engine process for durable orchestration, provider subprocesses, and SSE.

Both processes share TypeScript contracts through workspace packages. SQLite is the only durable datastore. The filesystem stores workspaces, artifacts, and raw provider transcripts.

## Process diagram

    +----------------------+
    | Next.js web process  |
    | board / graph / card |
    +----------+-----------+
               |
               | local HTTP + SSE
               v
    +----------------------+
    | Fastify engine       |
    | graph + workflow     |
    | run supervisor       |
    | event stream         |
    +----+------------+----+
         |            |
         v            v
    +---------+  +-------------+
    | SQLite  |  | Provider    |
    | + files |  | adapters    |
    +---------+  +----+--------+
                       |
              +--------+--------+
              |                 |
          Hermes           Claude Code

## Responsibilities

### Web process

- Render board, graph, inspector, and run console.
- Fetch snapshots through the engine.
- Subscribe to SSE.
- Send human commands through authenticated loopback routes.
- Hold UI-only state such as selection and viewport.
- Never own provider subprocesses or durable run truth.

### Engine process

- Own graph and workflow transactions.
- Compute readiness and validate transitions.
- Manage run leases and provider subprocesses.
- Persist normalized events.
- Stream events with replay.
- Manage workspaces and artifacts.
- Enforce worker/orchestrator permissions.
- Apply approval and cancellation policy.

### SQLite

Stores:

- boards
- columns and policy versions
- nodes
- edges
- runs
- events
- interactions
- artifacts metadata
- workspaces metadata
- provider profiles

Use WAL, foreign keys where practical, transactional migrations, and bounded busy timeout.

### Filesystem

Stores:

- scratch workspaces
- persistent workspace references
- Git worktrees
- artifact blobs
- raw provider streams
- engine logs

Paths are canonicalized and confined to configured roots.

## Queue and leases

The first version uses a database-backed queue.

A run row contains:

- status
- lease_owner
- lease_expires_at
- heartbeat_at
- provider_session_id
- attempt
- workspace_id

The engine claims eligible runs with a transactional compare-and-swap. Expired leases are reconciled before new runs start.

No Redis, BullMQ, or external broker is required.

## Run supervisor

The supervisor:

1. Reclaims expired leases.
2. Reconciles provider processes that died without a terminal event.
3. Starts queued runs within concurrency limits.
4. Streams provider events into normalized events.
5. Handles questions and approvals.
6. Classifies failed runs and exposes bounded retry choices.
7. Resumes, retries, or creates continuation runs according to policy and provider capability.
8. Closes runs only with durable terminal evidence.

## Streaming

The engine exposes SSE at a route such as:

    GET /events?board=<id>&after=<event_id>

Semantics:

- Durable event IDs.
- Last-Event-ID replay.
- Heartbeat comments during idle periods.
- Event payload size limits.
- Stream closes or becomes idle after terminal state according to client subscription.
- No polling for live run activity.

Browser commands use ordinary HTTP POST routes.

## Event storage

Every normalized event is persisted before broadcast. Raw provider output is stored separately and referenced by path. The UI never depends on raw provider formats.

## Provider process model

Adapters expose a common contract:

    discoverProfiles()
    listModels(profile): Promise<ModelDescriptor[]>
    start(input): AsyncIterable<ProviderEvent>
    sendInput(run, input): Promise<void>
    interrupt(run): Promise<void>
    resume(run): Promise<RunHandle>
    retry(run, options): Promise<RunHandle>
    capabilities(): ProviderCapabilities

Capabilities include:

- liveStreaming
- midRunInput
- sessionResume
- checkpointResume
- modelSelection
- retry
- pause
- toolPermissions
- usageReporting
- budgetEnforcement

The UI enables controls from the capability contract rather than assuming parity.

## Recovery

Recovery order:

1. Stop or reconcile orphan provider processes.
2. Expire stale leases.
3. Inspect raw provider tail and normalized event history.
4. Decide whether the run can resume.
5. Resume the same provider session when supported.
6. Otherwise create an explicit continuation run with a handoff packet.
7. Recompute graph readiness and emit a recovery event.

No recovery path silently marks work complete.

## Retry engine

Retry is a first-class operation, not a UI-only button.

1. Classify the failed run as retriable, retriable_with_changes, non_retriable, or unknown.
2. Resolve allowed platforms and models from node, column, and board policy.
3. Offer same configuration, model change, platform change, checkpoint resume, or continuation.
4. Create one new run linked through continuation_of_run_id or retry_of_run_id.
5. Preserve prior artifacts, interactions, errors, and review context.
6. Enforce one active run per node.
7. Record every automatic or human-triggered retry as an event.

Automatic retry has a bounded attempt count and a visible stop reason.

## Performance and backpressure

UI performance requirements:

- Scoped SSE subscriptions by board, node, or run.
- Coalesced assistant deltas.
- Virtualized event lists.
- Graph culling and on-demand heavy panels.
- No full-board rerender per token.

Engine performance requirements:

- Bounded per-client and per-run queues.
- Backpressure for slow SSE consumers.
- Incremental raw-stream writes.
- Batched event persistence where durability allows.
- Indexed board, run, and event queries.
- Provider parsing and file I/O kept off the request-critical path.

A slow browser must not exhaust engine memory or delay provider execution.

## Local paths

Proposed default root:

    ~/.local/share/work-graph/

Contents:

    boards/<board-id>/
      graph.db
      workspaces/
      artifacts/
      raw/
      logs/

Exact platform paths are decided during implementation. The engine must support an explicit data-root override for tests.

## Concurrency

Initial limits:

- one engine process per data root
- configurable maximum active runs
- per-provider concurrency cap
- per-model concurrency cap when the provider requires it
- one active run per node
- optional per-executor-profile cap

The graph engine remains correct even if concurrency is set to one.

## Failure boundaries

- UI failure does not stop engine runs.
- Engine restart reconciles durable state.
- Provider crash does not corrupt graph state.
- Adapter parse failure records a protocol error and stops only that run.
- Event broadcast failure does not roll back durable state.
- A missing workspace fails the run before provider execution.
- Retry cannot bypass run ownership, reviewer separation, or approval policy.

## Explicit non-architecture

No microservices, remote queue, hosted database, multi-user auth, collaborative editing, or direct Hermes database access.
