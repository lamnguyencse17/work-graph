# Work Graph - Master Plan

> This file is the plan of record for Phases 1-9 as it was written before the
> build. It is kept for the reasoning behind each decision, not as a description
> of the tree. Where it and the checkout disagree, the checkout wins:
>
> - The current phase plan is `docs/plans/v2-hardening/MASTER_PLAN.md`; live
>   state is `STATUS.md`.
> - The drawn tree below is flatter in practice: web components live directly
>   under `apps/web/src/components/` rather than in `components/board/`, the
>   engine's HTTP layer is `apps/engine/src/http/`, and
>   `apps/web/src/observability/` was never created.
> - Two workspaces were added after this plan: `packages/workflow` and
>   `apps/desktop` (the Tauri shell).
> - Per-feature history is in `docs/history/PROGRESS-ARCHIVE.md`.

## Status

Phases 1–9 are implemented and verified in this checkout; the gate record lives in `docs/history/PROGRESS-ARCHIVE.md` and the current counts in `STATUS.md`. The persistence model below reflects the current `apps/engine/src/db/schema.ts`. The phases below are the record of what was built and why, and future code changes require explicit authorization.

## Backlog

`docs/backlog.md` is the list of what the plan required and the build did not do:
thirty-eight items, `B-01` to `B-38`, each stating the symptom, the code at a `file:line`,
and the decision it waited on. Every one is closed; the list stays as the record.

An item is closed when its commit lands and the doc that described it has been corrected.
Nothing is removed from the backlog by being deprioritised; it is moved.

## Architecture overview

Work Graph is a local modular monolith:

- Next.js renders board, graph, inspector, and run console.
- Fastify engine owns graph/workflow transactions, run supervision, provider subprocesses, and SSE.
- SQLite stores durable graph and runtime truth.
- Filesystem stores workspaces, artifacts, and raw provider streams.
- Hermes and Claude Code are adapters behind one provider contract.

The graph is canonical. Columns are workflow states. AI transitions are proposals validated by deterministic policy.

## Target repository tree

    work-graph/
      AGENTS.md
      CONTEXT.md
      README.md
      VISION.md
      SECURITY.md
      AI_GUARDRAILS.md
      MASTER_PLAN.md
      PROGRESS.md
      package.json
      pnpm-workspace.yaml
      tsconfig.base.json
      .env.example

      apps/
        web/
          package.json
          next.config.ts
          src/
            app/
              layout.tsx
              page.tsx
              board/page.tsx
              graph/page.tsx
              node/[id]/page.tsx
              api/[...proxy]/route.ts
            components/
              board/
                board-view.tsx
                board-column.tsx
                node-card.tsx
                column-settings.tsx
                executor-selector.tsx
                reviewer-selector.tsx
                retry-dialog.tsx
              graph/
                graph-view.tsx
                graph-node.tsx
                graph-edge.tsx
                graph-toolbar.tsx
              inspector/
                node-inspector.tsx
                node-overview.tsx
                node-activity.tsx
                node-conversation.tsx
                node-artifacts.tsx
                node-decisions.tsx
              run/
                run-console.tsx
                run-event-list.tsx
                run-composer.tsx
                run-controls.tsx
                retry-controls.tsx
              attention/
                attention-inbox.tsx
              ui/
                button.tsx
                input.tsx
                dialog.tsx
                tabs.tsx
                badge.tsx
                tooltip.tsx
            lib/
              api-client.ts
              sse-client.ts
              query-client.ts
              ui-store.ts
            styles/
              globals.css
              tokens.css

        engine/
          package.json
          src/
            index.ts
            server.ts
            config.ts
            db/
              client.ts
              migrate.ts
              schema.ts
            graph/
              repository.ts
              readiness.ts
              traversal.ts
              validation.ts
              invalidation.ts
            workflow/
              repository.ts
              compiler.ts
              validator.ts
              transitions.ts
            runs/
              supervisor.ts
              queue.ts
              leases.ts
              recovery.ts
              retry.ts
              workspace.ts
              backpressure.ts
            events/
              store.ts
              bus.ts
              sse.ts
            interactions/
              service.ts
              approval.ts
            api/
              boards.ts
              nodes.ts
              provider-profiles.ts
              edges.ts
              runs.ts
              interactions.ts
              events.ts
              artifacts.ts
            security/
              local-token.ts
              origin.ts
              redaction.ts
            observability/
              logger.ts
              diagnostics.ts

      packages/
        contracts/
          package.json
          src/
            index.ts
            node.ts
            edge.ts
            column.ts
            run.ts
            event.ts
            interaction.ts
            provider.ts
            transition.ts

        graph/
          package.json
          src/
            index.ts
            types.ts
            ready.ts
            cycle.ts
            descendants.ts
            critical-path.ts

        workflow/
          package.json
          src/
            index.ts
            column-policy.ts
            compile-brief.ts
            validate-transition.ts
            default-columns.ts

        adapters/
          hermes/
            package.json
            src/
              index.ts
              client.ts
              profiles.ts
              event-map.ts
              capabilities.ts
              resume.ts
          claude/
            package.json
            src/
              index.ts
              process.ts
              stream-parser.ts
              event-map.ts
              capabilities.ts
              resume.ts

      tests/
        unit/
          graph/
          workflow/
          adapters/
        integration/
          db/
          engine/
          sse/
          performance/
          security/
        e2e/
          board.spec.ts
          graph.spec.ts
          run-console.spec.ts
          interactions.spec.ts
          retry.spec.ts
          performance.spec.ts

      docs/
        product-requirements.md
        domain-model.md
        workflow-contract.md
        worker-orchestrator.md
        architecture.md
        event-contract.md
        api-contract.md
        adapters/hermes.md
        adapters/claude.md
        tech-stack.md
        design-system.md
        testing-strategy.md
        roadmap.md
        open-questions.md

## Data model

The table and column names below match `apps/engine/src/db/schema.ts` and include every persisted field. That file remains authoritative for types, nullability, defaults, keys, indexes, and constraints.

### boards

- `id`
- `name`
- `goal`
- `default_executor_profile_id`
- `created_at`
- `updated_at`

### stages (columns)

A stage is a node with `kind = "stage"`; the board projects stages as columns. There is no
separate column table — migration `0000` created one, the runtime stopped writing it, and
`docs/backlog.md` item B-03 removes it. The fields below are the stage's, carried in the
node row and its `stage_json`.

- `id`
- `board_id`
- `name`
- `description`
- `guide_text`
- `position`
- `color_token`
- `icon`
- `workflow_state`
- `policy_json`
- `default_executor_profile_id`
- `default_reviewer_profile_id`
- `retry_policy_json`
- `policy_version`
- `created_at`
- `updated_at`

### nodes

- `id`
- `board_id`
- `type`
- `title`
- `body`
- `workflow_state`
- `column_id`
- `executor_platform`
- `executor_profile_id`
- `model_override`
- `reviewer_profile_id`
- `review_required`
- `retry_policy_json`
- `workspace_id`
- `priority`
- `acceptance_criteria_json`
- `result_json`
- `metadata_json`
- `parent_node_id`
- `external_ref`
- `policy_version`
- `last_run_id`
- `created_at`
- `updated_at`
- `completed_at`

### edges

- `id`
- `board_id`
- `source_node_id`
- `target_node_id`
- `type`
- `required`
- `label`
- `metadata_json`
- `created_at`

### runs

- `id`
- `node_id`
- `platform`
- `model`
- `executor_profile_id`
- `policy_version`
- `role`
- `attempt`
- `status`
- `retryability`
- `retry_reason`
- `retry_actions_json`
- `retry_of_run_id`
- `continuation_of_run_id`
- `provider_session_id`
- `reviewed_run_id`
- `workspace_id`
- `lease_owner`
- `lease_expires_at`
- `heartbeat_at`
- `started_at`
- `ended_at`
- `exit_reason`
- `error_json`
- `usage_json`
- `created_at`
- `updated_at`

### events

- `id`
- `board_id`
- `node_id`
- `run_id`
- `type`
- `actor_type`
- `actor_id`
- `payload_json`
- `created_at`

### interactions

- `id`
- `board_id`
- `node_id`
- `run_id`
- `type`
- `status`
- `request_json`
- `response_json`
- `answered_at`
- `approver_kind`
- `approver_run_id`
- `approver_node_id`
- `stale_at`
- `stale_reason`
- `created_at`

### artifacts

- `id`
- `board_id`
- `node_id`
- `run_id`
- `name`
- `path`
- `media_type`
- `size_bytes`
- `status`
- `created_at`

### workspaces

- `id`
- `board_id`
- `node_id`
- `path`
- `status`
- `created_at`
- `updated_at`

### review_decisions

- `id`
- `board_id`
- `node_id`
- `edge_id`
- `approved`
- `reviewed_run_id`
- `reviewer_run_id`
- `stale_at`
- `stale_reason`
- `created_at`

Review decisions are durable evidence consumed by graph readiness. Approver identity and run/edge binding are validated before persistence.

### check_results

- `id`
- `board_id`
- `node_id`
- `run_id`
- `name`
- `status`
- `evidence_json`
- `created_at`

### transitions

- `id`
- `board_id`
- `node_id`
- `run_id`
- `from_state`
- `to_state`
- `proposal_json`
- `validation_json`
- `actor_type`
- `actor_id`
- `created_at`

### policy_versions

- `id`
- `board_id`
- `column_id`
- `version`
- `policy_json`
- `created_by`
- `created_at`

### run_retry_links

- `run_id`
- `related_run_id`
- `relation`

### provider_profiles

- `id`
- `platform`
- `name`
- `config_json`
- `models_json`
- `role_defaults_json`
- `capabilities_json`
- `tool_permissions_json`
- `created_at`
- `updated_at`

Provider secrets are not stored in this table.

## API surface

Full request and response shapes are defined in `docs/api-contract.md`.

Core routes:

- GET /health
- GET /api/boards
- POST /api/boards
- GET /api/boards/:id/graph
- POST /api/nodes
- PATCH /api/nodes/:id
- GET /api/provider-profiles
- POST /api/edges
- DELETE /api/edges/:id
- POST /api/nodes/:id/transitions
- POST /api/runs
- GET /api/runs/:id
- POST /api/runs/:id/input
- POST /api/runs/:id/interrupt
- POST /api/runs/:id/retry
- POST /api/interactions/:id/response
- GET /api/events
- GET /api/artifacts/:id

All mutating routes require the local token and Origin validation.

## Frontend pages

### Board

    +--------------------------------------------------------------+
    | Board header: name, goal, view switch, attention count        |
    | Live: active runs, waiting, failed, retrying, reviewer queue  |
    +----------------+----------------+----------------+-------------+
    | Triage         | Ready          | Running        | Review     |
    | [node card]    | [node card]    | [live node]    | [node card] |
    | platform/model | reviewer       | retry state    | reviewer    |
    | [node card]    | [node card]    | [waiting node] |             |
    +----------------+----------------+----------------+-------------+
    | Selected node opens the right-side inspector                  |
    +--------------------------------------------------------------+

### Graph

    +--------------------------------------------------------------+
    | Graph toolbar: layout, filters, fit, zoom                     |
    |                                                              |
    |   [Research A] ----+                                         |
    |                   +----> [Synthesis] ----> [Review]          |
    |   [Research B] ----+                                         |
    |                                                              |
    | Selected node opens the same inspector as board view          |
    +--------------------------------------------------------------+

### Node inspector

    +--------------------------------------+
    | Overview | Graph | Activity | Files  |
    | Decisions | Conversation              |
    +--------------------------------------+
    | Goal and acceptance criteria         |
    | Platform, model, executor, reviewer  |
    | Retry classification and history     |
    | Live run console                    |
    | Questions and approvals             |
    | Transition history                  |
    +--------------------------------------+

### Attention inbox

    +--------------------------------------+
    | Waiting questions and approvals      |
    | - node title                         |
    | - exact decision needed              |
    | - age and run                        |
    | - deep link to interaction           |
    +--------------------------------------+

## Worker prompt contract

The worker system prompt is compiled from the workflow brief and includes:

    You are a Work Graph worker assigned to one node.

    Execute only the assigned node and run.
    Read the current graph context and column policy before acting.
    Stay inside the assigned workspace and tool permissions.
    Stream meaningful progress and completed checks.
    If a required decision is missing, request an interaction instead of guessing.
    If an action crosses an approval boundary, request approval before acting.
    Do not change workflow policy, graph topology, credentials, or other runs.
    Produce durable artifacts for required outputs.
    End with a structured transition proposal containing evidence and unresolved risks.
    Stop immediately if your run no longer owns the node.

The user prompt contains:

- node goal
- acceptance criteria
- platform and model
- reviewer profile when required
- current column guide
- allowed transitions
- graph neighbors
- input artifacts
- prior run summary and retry classification
- workspace path
- tool permissions
- approval boundaries

## Orchestrator prompt contract

    You are a Work Graph orchestrator.

    Shape and route work; do not execute concrete implementation work yourself.
    Read the current graph and decompose the goal into bounded nodes.
    Create typed edges only for real dependencies, review gates, or artifact flow.
    Run independent lanes in parallel.
    Assign each node to an appropriate platform, model, executor profile, and reviewer.
    Do not pre-create detailed structure that depends on unknown findings.
    Monitor worker events and route questions, approvals, reviews, failures, and retries.
    Do not change workflow policy, act as reviewer, or approve your own actions.
    Record every graph mutation with your orchestrator run id.

## Transition output contract

Every worker and reviewer ends with:

    {
      "outcome": "propose_transition",
      "proposed_state": "review",
      "summary": "...",
      "evidence": [],
      "completed_checks": [],
      "unresolved_risks": [],
      "approval_request": null
    }

If the agent needs human input:

    {
      "outcome": "request_interaction",
      "type": "question",
      "question": "...",
      "context": "...",
      "options": []
    }

## Implementation phases

### Phase 1 - Graph and workflow core

- SQLite schema and migrations.
- Node and edge repositories.
- Per-node platform, model, reviewer, and retry policy fields.
- Cycle validation.
- Readiness computation.
- Column policy schema.
- Transition validator.
- Retry classification.
- Default columns.

Exit: deterministic tests prove graph readiness, transition validation, reviewer separation, and retry classification without UI or providers.

### Phase 2 - Board and graph projections

- Next.js shell.
- Board view with dnd-kit.
- Graph view with React Flow and ELK.
- Shared inspector selection.
- Per-node platform/model and reviewer selectors.
- Maximum-visibility cards, graph nodes, and status summaries.
- Node and edge mutation APIs.

Exit: a user can create a graph, configure executor and reviewer, move a node through valid columns, and see both views stay consistent.

### Phase 3 - SSE and run supervisor

- Durable event store.
- SSE replay.
- Bounded queues and backpressure.
- Database-backed queue and leases.
- Run lifecycle.
- Retry engine and retry API.
- Workspace creation.
- Crash reconciliation.

Exit: a simulated provider streams events, reconnects with replay, survives a slow consumer, retries with explicit configuration, and recovers after process death.

### Phase 4 - Hermes adapter

- Profile discovery.
- Model discovery and selection.
- Hermes process or gateway client.
- Event normalization.
- Capability detection.
- Interrupt, retry, and resume behavior.

Exit: a bounded real Hermes scratch task streams live events, records its model, retries safely, and completes with verified provider output.

### Phase 5 - Inspector and run console

- Node tabs.
- Live activity list.
- Platform/model and reviewer visibility.
- Run controls.
- Retry controls and history.
- Artifact display.
- Usage and diagnostics.

Exit: a user can supervise and retry a live or failed run without leaving the card.

### Phase 6 - Human interaction loop

- Questions.
- Approvals.
- Steering.
- Separate reviewer assignment and review run.
- Waiting states.
- Same-session resume where supported.
- Continuation runs where not supported.
- Attention inbox with retry and review items.

Exit: a worker asks a question, the human answers in the card, a separate reviewer can approve or request changes, and the same logical work continues without reconstructing the task.

### Phase 7 - Claude Code adapter

- Version-probed stream-json process; no TUI screen scraping or in-process preload.
- Strict capability manifest for streaming, exact resume, mid-run input, permission/question/plan/elicitation dialogs, interrupt, usage, cost, context, activity, and source liveness.
- Provider-id correlation for sessions, prompts, messages, tools, dialogs, and subagents.
- Deterministic completion from the terminal result, never idle-looking state or text concatenation.
- Prompt lifecycle: queued, delivered, received, failed; engine acceptance is not provider application.
- First-writer-wins dialog resolution with actor and resolution source.
- Exact session-id resume; no picker or `latest` resume.
- Permission profile with no broad bypass by default.
- Retry and continuation behavior with an immutable runtime snapshot.
- Usage mapping and explicit absence for unsupported cost/context/activity fields.
- Public-protocol fixtures plus a separately authorized live gate.

Exit: the same graph, reviewer, retry, and interaction flow works with Claude Code at the capabilities the installed version actually proves; unsupported controls are visibly disabled. See `docs/research/zclaude.md` for the session-contract evidence.

### Phase 8 - Hardening

- Security tests.
- Failure injection.
- Redaction at the storage boundary: a credential-bearing prompt is refused before it can be stored,
  never masked for display — a masked approval asks a human to approve text they did not read
  (`docs/plans/dialog-transport-and-phase-8-closure.md`, "Recorded debt").
- UI and backend performance tests.
- Slow-consumer and backpressure tests.
- UX acceptance checks for visibility, questions, failures, and retries.
- Documentation and recovery runbooks.

Exit: failure modes are observable, performance budgets hold, UX acceptance criteria pass, and no high-risk action bypasses approval.

### Phase 9 - Optional Tauri shell

- Native window.
- Daemon lifecycle.
- OS notifications.
- Packaging.

Exit: optional local desktop package starts the same web UI and engine without changing core contracts.

## Testing strategy

Detailed in `docs/testing-strategy.md`.

- Vitest for graph, workflow, contracts, and adapter parsers.
- Integration tests for SQLite, leases, SSE, and API authorization.
- Playwright for board, graph, inspector, and interaction flows.
- Fake providers for deterministic runtime tests.
- Live provider smoke tests only with explicit authorization and scratch workspaces.
- Typecheck is mandatory for TypeScript changes.

## Risks and mitigations

| Risk                                       | Likelihood | Impact | Mitigation                                                    |
| ------------------------------------------ | ---------- | ------ | ------------------------------------------------------------- |
| Hermes public streaming surface is limited | Medium     | High   | Capability tiers and honest UI degradation                    |
| Claude CLI protocol changes                | Medium     | Medium | Adapter isolation and versioned fixtures                      |
| Graph semantics become too complex         | Medium     | High   | Typed edges, narrow first release, strong invariants          |
| Custom columns become policy spaghetti     | Medium     | High   | Guide plus structured policy, versioning, validation pipeline |
| Provider output injects instructions       | High       | High   | Treat output as untrusted data, no policy authority           |
| Local API exposed accidentally             | Low        | High   | Loopback bind, token, Origin checks                           |
| Run loses context after human answer       | Medium     | High   | Same-session resume, checkpoint, continuation packet          |
| UI re-renders on every token               | High       | Medium | Scoped stores, virtual lists, coalesced deltas                |
| Slow SSE consumer exhausts memory          | Medium     | High   | Bounded queues, backpressure, replay                          |
| Retry loops repeat invalid work            | Medium     | High   | Retry classification, bounded attempts, visible stop reason   |
| Reviewer is bypassed or self-assigned      | Medium     | High   | Separate reviewer resolution and permission checks            |
| Scope expands into team features           | Medium     | High   | Explicit non-goals and no identity model                      |
| Direct Hermes DB coupling                  | Medium     | High   | Prohibit direct DB access in security rules                   |

## Definition of done for the first release

- Graph and workflow core tests pass.
- Board and graph views share one canonical model.
- Every node can select platform and model.
- A reviewer can be assigned separately from the orchestrator.
- Maximum visibility requirements pass across cards, graph, inspector, and run console.
- Every unsuccessful run exposes retry choices or a non-retriable reason.
- Custom column guide and policy change agent behavior.
- Hermes streams live activity.
- Human question and approval loop works without losing context.
- Claude Code repeats the same flow.
- UI and backend performance budgets pass.
- UX acceptance criteria pass.
- Security boundaries are tested.
- No team features exist.
- No Hermes board import/export exists.
