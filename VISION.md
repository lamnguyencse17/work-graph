# Work Graph - Vision

> This is the founding statement of intent. It is not a specification: the
> current contracts are under `docs/`, the current state is `STATUS.md`, and the
> current program is `docs/plans/v2-hardening/MASTER_PLAN.md`. Read this for why
> the product exists, not for what it currently does.

## Elevator pitch

A local-first AI work system where a typed graph captures how work relates, custom columns define how work progresses, and live agent runs can ask, approve, and resume without losing context.

## Problem

Kanban boards are useful for organizing work but weak at expressing the dependency topology that AI execution needs. Hermes Kanban provides durable tasks, workers, dependencies, and review, but its finite worker model does not naturally support live human steering or mid-run questions.

The goal is not to fork Hermes. The goal is to build an independent product that preserves the useful Kanban mental model while making the graph, workflow policy, and human interaction loop first-class.

## Core principles

1. The graph is canonical. Columns are a projection of node state.
2. Every transition is a validated state change, not a free-form status edit.
3. Custom columns carry both human guidance and machine-enforced policy.
4. AI proposes; the engine validates; the human decides when authority is required.
5. A worker executes one node. An orchestrator shapes and routes the graph. A reviewer is a separate role. Their permissions differ.
6. Every node can choose Hermes or Claude Code and its model.
7. Live streaming and maximum visibility are the default. Polling is not the primary interaction model.
8. Every unsuccessful run exposes safe retry choices or a clear non-retriable reason.
9. Hermes is the reference adapter. Claude Code is the second adapter.
10. Single-user and local-first. No collaboration platform surface.
11. Provider credentials and raw transcripts stay local.
12. No direct writes to Hermes Kanban storage.
13. UI and backend performance are release requirements.
14. UX is the primary product success criterion.

## Target audience

A technical single user who runs multiple local AI agent profiles and wants:

- durable work tracking
- dependency-aware AI execution
- live visibility and steering
- custom workflow stages
- review and approval gates
- a graph view of complex work
- Hermes and Claude Code execution from one interface

## Product scope

### Phase 1 - Workflow foundation

- SQLite persistence
- Graph nodes and typed edges
- Readiness and cycle validation
- Custom columns
- Workflow policy compiler
- Transition proposal validation

### Phase 2 - Board and graph projections

- Kanban board view
- Graph canvas view
- Shared selection and inspector
- Per-node platform, model, and reviewer controls
- Drag-and-drop transitions
- Maximum-visibility node cards and graph nodes
- Live state, attention, failure, and retry badges

### Phase 3 - Realtime runtime

- Durable event log
- SSE streaming with replay and backpressure
- Run supervisor
- Retry classification and bounded retry engine
- Workspace lifecycle
- Hermes live adapter

### Phase 4 - Interactive execution

- Card inspector
- Run console
- Human steering
- Questions and approvals
- Same-session resume where supported

### Phase 5 - Claude Code

- Stream-json adapter
- Session persistence and resume
- Tool permission profiles
- Usage and cost events

### Phase 6 - Optional native shell

- Tauri wrapper around the local web UI
- Local daemon lifecycle
- Native window and OS notifications

## Non-goals

- Team or organization features
- Multi-user permissions
- Real-time collaborative cursors or presence
- Hosted multi-tenant service
- Redis, Kafka, Kubernetes, or Postgres
- General-purpose automation platform
- Plugin marketplace
- Hermes fork or patch
- Direct Hermes SQLite writes
- Hermes board import/export
- Two-way synchronization with Hermes Kanban
- Unbounded autonomous self-modification of workflow policy
- Silent model self-approval for high-risk actions

## Success metrics

The first release succeeds if a single user can:

1. Create a graph of work with blocking and review edges.
2. Define a custom column whose guide changes agent behavior.
3. Configure different platforms and models for different nodes.
4. Start a Hermes worker and watch live normalized events.
5. Ask a question mid-run and resume without reconstructing the task.
6. Assign a reviewer separately from the orchestrator.
7. See the same node in board and graph views with full execution visibility.
8. Recover or retry a failed run with explicit platform/model choices.
9. Repeat the flow with Claude Code without changing the workflow contract.
10. Recover a crashed run without losing the graph or audit history.
11. Keep the UI responsive during live streaming and the engine responsive under concurrent load.

## Proposed stack

| Layer | Choice | Rationale |
|---|---|---|
| Web UI | Next.js, React, TypeScript | Mature product UI and local BFF |
| Styling | Tailwind v4, customized shadcn/ui | Owned components with token control |
| Board DnD | dnd-kit | Accessible, deterministic board interaction |
| Graph | React Flow + ELK | Typed graph canvas and automatic layout |
| Server state | TanStack Query | Snapshot cache and mutations |
| UI state | Zustand | Selection, filters, viewport |
| Engine | Node.js + Fastify | Long-lived run supervisor and SSE |
| Persistence | SQLite + Drizzle | Local, transactional, zero operations |
| Queue | Database-backed leases | No Redis dependency |
| Realtime | SSE | Replayable one-way event stream |
| Hermes | Existing gateway/CLI surfaces | First-class adapter without forking |
| Claude | Claude Code stream-json | Bidirectional provider stream and session resume |
| Tests | Vitest + Playwright | Unit, integration, and real UI verification |
| Packaging | Local web + daemon, optional Tauri | Simple local-first delivery |
