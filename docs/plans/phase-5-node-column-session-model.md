# Phase 5 — One Node aggregate, stage projections, and session-grade runs

**Status:** Phase 5A Tasks 1-10 implemented and verified; Task 11 is next. Remaining phases are proposed. The model direction below supersedes the earlier "keep column and node distinct" recommendation.

**Baseline:** `feat/work-graph-implementation` at `dffbd23`; Task 11 is next.

**Research sources:**

- Zeron `zeronsh/zeron` at `7ac34e0b3558c1691b3ed399c539ccf58797ccf0`
- Hermes ACP spike, `docs/research/hermes-transport.md`, run 2026-11-30 against Hermes 0.23.4

**Decision:** A column is a node. The only persisted workflow object is `Node`. A stage is a node with `kind = "stage"`; an ordinary work item is a node with `kind = "work"`. The board's columns are a projection over stage nodes, not a second entity. Plain nodes can be inserted between stages without becoming stages.

---

## 1. Why this model

The current split (`columns` table + `nodes` table) duplicates policy and forces the UI to ask the same question twice. It also makes an in-between node impossible without inventing another column.

One aggregate gives:

- one identity, one lifecycle, one policy surface;
- arbitrary graph shapes between stages;
- stage policy inherited by work nodes through `stage_node_id`;
- one place to attach runs, reviews, acceptance criteria, and history;
- a board that remains a projection, not a second data model.

The cost is a migration and a compatibility layer. That cost is paid once; the duplication otherwise recurs in every new feature.

---

## 2. Domain model

```text
Node
  id
  board_id
  kind: "stage" | "work"
  parent_node_id: Node | null        # containment; stage can contain work or another stage
  stage_node_id: Node | null         # work node's owning stage; null for detached/interstitial nodes
  order: number                      # stage order; work order inside a stage
  type: task|milestone|decision|review|artifact|stage
  title
  body
  workflow_state
  stage: StageConfig | null          # required when kind = "stage"
  ...existing work fields (executor overrides, reviewer, acceptance, result, metadata)
  ...existing run fields (last_run_id)
```

`StageConfig` contains what `Column` contains today:

```text
description
guide_markdown
color_token
icon
policy
default_executor_profile_id
default_reviewer_profile_id
retry_policy
```

Invariants:

- `kind = "stage"` requires `stage != null`, `type = "stage"`, and `stage_node_id = null`.
- `kind = "work"` requires `stage = null`.
- A work node may have `stage_node_id = null`. That is an interstitial node: it exists in the graph and may sit on an edge between two stages, but it is not a column.
- A stage node can be followed by another stage node directly, or by any number of work nodes. Inserting a work node between stages never creates a stage.
- `parent_node_id` is containment. `stage_node_id` is board placement. Edges are flow. They are different relations and must not be conflated.
- A work node's effective execution policy resolves from its own explicit overrides, then its owning stage node, then the board, then the profile role default. Existing `packages/workflow/src/resolution.ts` already implements the precedence; it will be extended with provenance.

Board vocabulary remains:

- **Column** = a stage node, rendered as a lane.
- **Card** = a work node with `stage_node_id` set.
- **Between stages** = work nodes with `stage_node_id = null` connected by edges.

The API may keep `column_id` as a compatibility alias for `stage_node_id` in v1. Internally, only `stage_node_id` exists after the migration.

---

## 3. Migration: expand, project, contract

Do not rewrite the tables in one destructive step.

### Expand

Add to `nodes`:

- `kind TEXT NOT NULL DEFAULT 'work' CHECK (kind IN ('stage','work'))`
- `stage_node_id TEXT NULL REFERENCES nodes(id)`
- `order INTEGER NOT NULL DEFAULT 0`
- `stage_json TEXT NULL` — validated by the stage contract, used when `kind = 'stage'`

Keep `columns` and `nodes.column_id` during the transition.

### Backfill

For every column:

1. Create a stage node with the same board, title/name, description/body, workflow state, order, color, icon, guide, policy, defaults, retry policy, and policy version.
2. Prefer preserving the column id as the stage node id. If a node already uses that id, allocate a new stage id and record a mapping.
3. Rewrite every work node's `stage_node_id` from its `column_id`.
4. Remap `policy_versions.column_id` to the stage node id.
5. Assert every non-null `column_id` has a target stage node and every stage node belongs to the same board.

The backfill is a deterministic migration plus a verification query. If any assertion fails, the migration aborts; no partial commit.

### Project

Switch reads to the node aggregate:

- `getBoardGraph` builds `columns` from stage nodes and `nodes` from work nodes.
- `getColumn`/`listColumns` are projections over stage nodes for compatibility.
- `updateColumn` updates the stage node and appends a policy version.
- `createNode`/`moveNode` write `stage_node_id`; the old `column_id` is derived for the compatibility DTO.
- `createNode` with `kind = "stage"` is the only way to add a column.

### Contract

After one compatibility window, drop `columns` and `nodes.column_id`, remove the aliases, and rename API fields to `stage_node_id`. The migration test suite runs both shapes until then.

### Why not keep a separate `columns` table forever

A second table means a second set of invariants, a second policy version path, and a second object to keep in sync on every move. The projection costs one query and one mapper; the table costs permanent duplication.

---

## 4. UI shape

### Board

- Columns render stage nodes in `order`.
- Column header opens **Stage settings** — the same stage node, not a separate column form.
- **Add stage** creates a stage node.
- **New node** creates a work node in the selected stage.
- Work nodes with `stage_node_id = null` appear in a **Between stages** rail, never as a lane.
- Dragging a card sets `stage_node_id`; the engine validates the target stage policy.
- Graph view supports **Insert node on edge**: create a work node (task, decision, or review), split `A -> C` into `A -> B -> C`, and leave `B.stage_node_id` null unless the user explicitly assigns a stage.

### Node workspace

A single component handles both roles:

- `kind = "stage"`: Stage tab (name, guide, policy, defaults, retry, WIP), Brief, Connections.
- `kind = "work"`: Brief, Activity, Review, Connections. Execution and review policy are inherited and read-only until **Override for this node** is opened.
- The header shows the effective executor with provenance: `Hermes · worker · model-x (from Ready)`.
- Interstitial work nodes show `Between stages` and their edges instead of a column.

The create dialog defaults to a work node. Creating a stage is a distinct, explicit action.

---

## 5. What to take from Zeron

| Zeron pattern                                                                         | Work Graph application                                                                                                 |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| One harness port with capability flags (`crates/harness/src/lib.rs:300-503`)          | Provider capability manifest: transport, resume, fallback, steering, interrupt, input requests, deterministic turn end |
| `RunRequest` carries every execution decision (`crates/proto/src/agent.rs:594-678`)   | Immutable run snapshot; UI displays provenance instead of re-asking                                                    |
| `SessionStatus` is richer than process state (`crates/proto/src/entities.rs:562-632`) | Derived attention: working, needs input, needs approval, failed, completed unseen                                      |
| Durable commands, claimed before execution (`docs/remote-send-delivery.md:18-99`)     | `run_commands` with idempotency and `accepted -> claimed -> applied/rejected`                                          |
| Explicit resume fallback (`crates/harness/src/lib.rs:88-120`)                         | `resume_fallback` capability and bounded continuation packet                                                           |
| Mock harness and recorded fixtures                                                    | Fake executable plus protocol fixtures for every adapter                                                               |
| Native protocol preferred over adapter-mediated ACP                                   | Keep Hermes stream-json until ACP live-turn evidence wins                                                              |

Do not take: CRDT document sync, multi-device relay, eleven adapters at once, or provider execution inferred from an HTTP ACK.

### What to take from zclaude

Pinned research: `docs/research/zclaude.md` at `5c7239f301c6960a0630f20487de536895c30ed1`.

| zclaude pattern                                                | Work Graph application                                                                                |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Independent authoritative sources with `meta.sources` liveness | Strict capability manifest; missing source removes or labels dependent features                       |
| `turn.end` waits for the transcript end marker                 | Completion waits for the provider terminal record; idle is not completion                             |
| Provider prompt/message/tool/dialog ids                        | Deterministic correlation across hooks, transcript, stream, and terminal result                       |
| Prompt states `queued -> delivered -> received -> failed`      | Durable command acceptance is separate from provider application                                      |
| Held dialog plus first-writer-wins resolution                  | One run/dialog binding, auditable actor, stale-answer rejection, prompts queue while dialogs are open |
| Structured activity taxonomy                                   | Attention input without a second persisted run status                                                 |
| Bounded transcript projection; raw records stay private        | Reuse Work Graph's durable-event/raw-output split                                                     |
| Owner-only socket and private files                            | Treat any future provider control socket as a credential                                              |
| Public-protocol integration tests                              | Fake executable and fixtures first; live provider gate only with explicit authorization               |

Do not take: TUI screen scraping, in-process preload/monkey-patching, arbitrary/newest socket attachment, or adapter-owned durable history.

---

## 6. Hermes transport spike — complete

The authorized spike ran against Hermes 0.23.4 without sending a prompt. Full evidence: `docs/research/hermes-transport.md`.

Observed:

- ACP handshake works with protocol 1.
- `session/new` returns a session id, 18-model catalog, three modes, three config options, and Hermes provenance.
- `session/list` returned `[]` immediately after `session/new` with no prompt; it is not proof that a new session exists.
- `session/load` and `session/resume` with an unknown id returned JSON-RPC `not_found`; the installed process failed closed in this probe.
- `session/cancel` is a notification; live cancellation is unverified.
- Isolated-home startup needed dependency bootstrap once; a warm home was immediate.
- `HERMES_HOME` alone collided with the host gateway. The probe also isolates `HERMES_GATEWAY_LOCK_DIR` and `XDG_STATE_HOME`.

Decision: keep `stream-json` as the default. ACP remains an optional transport behind the capability manifest, pending a separately authorized live-prompt spike. No adapter rewrite is authorized by the handshake result.

---

## 7. Plan of work

### Phase 5A — Unified node storage and compatibility

**Task 1 — Contracts and ADR**

Files:

- Modify `packages/contracts/src/node.ts`
- Create `packages/contracts/src/stage.ts`
- Modify `packages/contracts/src/column.ts` (projection type)
- Create `docs/adr/0001-node-as-stage.md`
- Test `packages/contracts/test/node.test.ts`, `stage.test.ts`

Define `nodeKindSchema`, `stageConfigSchema`, and the invariant that stage config is present only for stage nodes. Keep `columnSchema` as a projection alias for the first compatibility window.

Verify: contract tests reject a stage without config, a work node with config, and a stage with `stage_node_id`; accept an interstitial work node.

**Task 2 — Expand schema**

Files:

- Modify `apps/engine/src/db/schema.ts`
- Migration `apps/engine/migrations/0002_node_stage.sql` + meta snapshot/journal
- Modify `apps/engine/src/db/mappers.ts`

Add `kind`, `stage_node_id`, `order`, `stage_json`, and indexes on `(board_id, kind, order)` and `(stage_node_id)`. Keep the old columns table and `column_id`.

Verify: migration applies to a fresh database; `db.test.ts` asserts the new columns and foreign key.

**Task 3 — Backfill and invariants**

Files:

- Create `apps/engine/src/db/backfill-stage-nodes.ts`
- Modify `apps/engine/src/db/client.ts` and `apps/engine/src/db/schema.ts`
- Migration `apps/engine/migrations/0003_stage_node_contract.sql` + meta snapshot/journal
- Explicit invocation documented in `docs/plans/phase-5-migration.md`
- Test `apps/engine/test/stage-migration.test.ts`

Create stage nodes from columns, preserve ids where possible, map collisions, backfill `stage_node_id`, remap policy versions, and abort on any mismatch.

Verify: legacy fixture with two boards, collisions, orphan nodes, and policy versions migrates with exact counts; a deliberately orphaned `column_id` aborts.

**Task 4 — Repository projection**

Status: complete and verified in `a0247ce`.

Files:

- Modify `apps/engine/src/db/mappers.ts`
- Modify `apps/engine/src/graph/repository.ts`
- Test `apps/engine/test/graph-repository.test.ts`
- Test `apps/engine/test/http/server.test.ts`
- Test `apps/engine/test/runtime-supervisor.test.ts`
- Record the implementation and evidence in `docs/plans/phase-5-repository-projection.md`

Stage nodes are authoritative for columns; work nodes use nullable `stage_node_id`. Current DTO adapters remain for callers, but pre-backfill rows are unsupported. Canonical stage writes maintain the columns mirror transactionally because current workflow and HTTP consumers still read it. Work writes derive physical `column_id` from `stage_node_id`. Stage board ownership is immutable, and edges accept placed work endpoints only.

Verify: canonical stage/work round-trips, deterministic ordering, column projection, interstitial work, alias synchronization, strict stage references, transactional mirror rollback, rejected stage board moves, invalid edge endpoints, and side-effect-free HTTP rejection. Focused repository suite passed 39 tests; engine suite passed 304 tests; full `pnpm check` passed 47 files / 1,444 tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, source-only gitleaks, and diff hygiene passed.

**Task 5 — HTTP compatibility and stage creation**

Status: complete and verified in `e708f44`.

Files:

- Modify `apps/engine/src/http/schemas.ts`
- Modify `apps/engine/src/http/server.ts`
- Test `apps/engine/test/http/server.test.ts`

`POST /api/nodes` accepts canonical stage creation with `kind = "stage"` and requires `stage` config. Work creation rejects stage config and accepts `stage_node_id: null` for interstitial nodes. New stages default to the next position after existing board stages; conflicting `stage_node_id` and `column_id` values are rejected. Placed work creation keeps the legacy `Node` response DTO.

The current server had no `PATCH /api/columns/:id` route, so Task 5 adds it as the legacy column-shaped alias for stage-node update. Stage and mirror updates stay transactional and publish `node.updated`.

Verify: old node creation and run/transition behavior, stage creation and raw columns mirroring, required stage config, rejected work-stage config, interstitial creation, default stage ordering, conflicting placement rejection, and legacy column patch projection. Focused stage-node suite passed 7 tests; full `pnpm check` passed 47 files / 1,451 tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, source-only gitleaks, and diff hygiene passed. Review `deleg_63001a52` found two edge cases; `deleg_6f0997e8` approved both fixes.

### Phase 5B — Board projection and node workspace

**Task 6 — Board renders stage nodes**

Status: complete and verified in `f29f051`.

Files:

- Modify `apps/engine/src/http/server.ts` to project `stage_nodes` and canonical `work_nodes` alongside legacy `columns`/`nodes`
- Test `apps/engine/test/http/server.test.ts`
- Modify `apps/web/src/components/board-view.tsx`, `board-context.tsx`, `work-graph-app.tsx`, `node-inspector.tsx`, `src/lib/types.ts`, `src/components/node-card.tsx`, and `src/app/globals.css`
- Test `apps/web/test/view-model.test.ts`, `board-context.test.tsx`, `board-view.test.tsx`, and `work-graph-app.test.tsx`

Columns are stage nodes in `order`; cards are work nodes by `stage_node_id`; `stage_node_id = null` cards appear in a **Between stages** rail. The HTTP projection keeps legacy `columns`/`nodes` for runtime consumers while exposing canonical stage/work collections to the UI.

Verify: board graph returns canonical stage and work collections; stage lanes follow stage order; placed work appears under its stage; null-stage work appears in the Between stages rail and opens a read-only inspector; interstitial selection and inspector survive reload; existing node creation, run, and graph views remain compatible.

Verification: full `pnpm check` passed 49 files / 1,456 source tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, source-only gitleaks, and diff hygiene passed. Review `deleg_404383ee` found that interstitial selection did not reach the inspector; `deleg_650b1422` approved the canonical work-node resolution and read-only interstitial inspector fix.

**Task 7 — Stage settings and add-stage**

Status: complete and verified in `85a49f3`.

Files:

- Create `apps/web/src/components/stage-settings.tsx`
- Modify `board-view.tsx`, `create-dialogs.tsx`, `board-context.tsx`, `node-card.tsx`, `src/lib/types.ts`, `src/lib/api.ts`, `src/app/globals.css`, `apps/engine/src/http/schemas.ts`, and `server.ts`
- Test `stage-settings.test.tsx`, `board-view.test.tsx`, and `apps/engine/test/http/server.test.ts`
- E2E `stage-settings.spec.ts`

Stage settings edit the stage node. **Add stage** is explicit. Saving bumps policy version and appends a version row.

Verify: stage policy save updates canonical stage and mirror transactionally, bumps `policy_version`, and appends `policy_versions`; explicit Add stage sends `kind: stage` with required config and omitted order gets the next position; a work card with no executor shows the stage default executor and stage provenance; focused server, component, accessibility, and request-ownership checks pass. The Playwright flow is authored and listed; live browser execution remains unrun pending explicit authorization.

Verification: full source-only `pnpm check` passed 50 files / 1,464 tests with all workspace typechecks, lint, and formatting. Engine passed 17 files / 312 tests; web passed 8 files / 69 tests. Build, Drizzle check, source-only gitleaks, and diff hygiene passed. Reviews `deleg_e2a0c087`, `deleg_1f3aeb60`, and `deleg_e27a584a` found retry-policy loss, stale-refresh ownership, and swallowed reload errors; all were fixed with regressions and the final re-review approved.

**Task 8 — Role-aware node workspace**

Status: complete and verified in `26b956f`.

Files:

- Replace `apps/web/src/components/node-inspector.tsx` with `node-workspace.tsx`
- Create `node-stage-panel.tsx`, `node-work-panel.tsx`
- Modify `stage-settings.tsx`, `work-graph-app.tsx`, `board-context.tsx`, `board-view.tsx`, `globals.css`
- Modify `apps/engine/src/http/schemas.ts`, `apps/engine/src/http/server.ts` so omitted work retry inherits from placement
- Test `node-workspace.test.tsx`, `work-graph-app.test.tsx`, `board-view.test.tsx`, `ui-accessibility.test.tsx`, `apps/engine/test/http/server.test.ts`
- E2E `node-workspace.spec.ts`

Stage nodes show stage controls; work nodes show inherited policy and an override disclosure. No policy inputs outside the stage panel or the override.

Verify: stage selection opens stage controls and survives reload; placed work shows inherited WIP, executor, reviewer, and retry policy without exposing policy inputs; an explicit override unlocks executor/model/reviewer/retry controls; clearing an override returns work fields to inherited values on save; interstitial work remains read-only; stage retry policy is copied when work creation omits retry policy, while explicit work retry remains authoritative; overview and connection editing stay available; focused component, accessibility, HTTP, and request-ownership checks pass. The Playwright flow is authored and listed; live browser execution remains unrun pending explicit authorization.

Verification: full source-only `pnpm check` passed 51 files / 1,471 tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, 20-file gitleaks, and diff hygiene passed. Review `deleg_2bf6261c` found stale E2E workspace selectors, a wrong default-stage target, and a lost shared input rule; all four were fixed and targeted re-review `deleg_d5cdd48e` approved. The Playwright flow remains listed only.

**Task 9 — Insert between stages**

Status: complete and verified in `1f5c442`.

Files:

- Create `apps/web/src/lib/edge-insertion.ts` and `insert-between.spec.ts`
- Modify `graph-view.tsx`, `board-context.tsx`, `create-dialogs.tsx`, `types.ts`, `graph-layout.ts`
- Modify `packages/graph/src/{adjacency,cycle,graph-index,ready,types}.ts`
- Modify `apps/engine/src/graph/repository.ts` and `apps/engine/src/http/server.ts`
- Test `insert-between.test.tsx`, `board-context.test.tsx`, `packages/graph/test/ready.test.ts`, `apps/engine/test/graph-repository.test.ts`, `apps/engine/test/http/server.test.ts`
- E2E `insert-between.spec.ts`

Inserting on an edge creates a work node with `stage_node_id = null`, rewires the edge, and shows the node in the between rail. It never creates a stage. Edge endpoints and cycle checks resolve canonical work nodes; graph snapshots carry `work_nodes`; gates sourced by non-executable interstitial work are ignored so readiness cannot strand a target.

Verify: A -> C becomes A -> B -> C; B has no stage; board rail shows B; no new column appears.

Verification: full source-only `pnpm check` passed 52 files / 1,478 tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, 19-file gitleaks, and diff hygiene passed. Review `deleg_b753f5bf` found interstitial edge creation/rendering blockers plus stale rail count, unreconciled rewrite failures, dialog error visibility, and keyboard access; review `deleg_516904b8` found readiness gating from the legacy projection; all were fixed with regressions. Targeted re-review `deleg_c20bf2b0` approved. The Playwright flow remains listed only.

### Phase 5C — Session-grade runs and attention

**Task 10 — Durable command plane**

Files:

- Create `apps/engine/src/runs/commands-repository.ts`, `commands-service.ts`
- Modify `db/schema.ts`, `mappers.ts`
- Migration `0004_run_commands.sql`
- Create `packages/contracts/src/run-command.ts`
- Test `run-commands.test.ts`

Table: `id`, `run_id`, `kind`, `idempotency_key`, `payload_json`, `state`, `error_code`, `claimed_at`, `claimed_by`, `applied_at`, `rejected_at`, `expired_at`, `abandoned_at`, timestamps. Unique `(run_id, idempotency_key)`. Claim before execute in one transaction.

Verify: duplicate key returns the same row; a crash after claim is detectable and fails closed, never retried; unsupported action is rejected without a provider spawn.

Implementation: submission is an insert-under-unique-key and replay compare, not a read-then-write race; a stored row is answered before the run-state gate, so a late retry after the run finished still returns the original row. Claim is a compare-and-set from `accepted` that also requires a live parent run, recording `claimed_by`; apply and reject require the same owner, and all three transitions parse the owner with one contract schema whose token alphabet the SQL CHECK mirrors, while the secret gate stays in the contract. A stale claim becomes terminal `expired` with `COMMAND_LEASE_EXPIRED`, an explicit unknown outcome rather than a rejection or a re-arm, because a timed-out executor and a crashed executor are indistinguishable and re-arming would permit a second provider execution. An unclaimed command whose run has ended becomes terminal `abandoned` with `RUN_TERMINAL` on the next read, a known non-delivery that resolves instead of staying pending forever; a claimed command is left to its executor, which still owns the unknown-outcome path. The cutoff must be at or before now. Commands require a live run; missing and terminal runs fail with typed errors. Idempotency-key and payload-JSON invariants are mirrored in SQL.

Verification: focused engine tests cover duplicate replay before and after apply, payload mismatch, single claim/apply, owner fencing, durable rejection, stale-claim unknown outcome, fresh-claim preservation, future cutoff, unclaimed rejection, missing and terminal runs, error-code shape, and each database CHECK; contract tests cover payload discrimination and state/timestamp invariants. Full source-only `pnpm check` passed 54 files / 1,556 tests with all workspace typechecks, lint, and formatting. Build and Drizzle check passed; changed files were gitleaks-clean; `git diff --check` passed. Independent review approved after one rejection. The two-pass thermos gate found the ownerless claim and overloaded rejection outcome in its first round; a second round over the completed range found a medium replay-ordering defect, a hand-listed live-status set, an over-permissive claim-owner rule, a command left pending forever after its run ended, and duplicated kind/payload and literal-code surfaces. All were fixed before Task 11, and the two migrations that introduced and then rebuilt `run_commands` were folded into one `0004_run_commands` because the branch is unpushed and no database can legitimately exist at the intermediate shape. Both passes then returned `PASS` on that head with residual contract-layer gaps, which were closed in a third round: claim now requires a live parent run in the same statement, the claim owner uses the shared token schema with the secret gate in both the writer and the row contract, the insert-conflict path repeats the idempotency compare, a submit replay settles an ended run's row instead of answering `accepted`, read-path reconciliation is best-effort so a failed repair cannot fail the read, and the pinned failure codes live in the state table beside the rest of the rule. Deferred to Task 11 with this plan on record: wiring the stale-claim sweeper to a production caller, binding an `answer` interaction to its run at the endpoint, and exporting only the contract symbols the endpoints consume. A focused verification pass over the third-round commits then reproduced one regression that round introduced — the insert-race compare compared an in-memory payload with its JSON-stored form, so a payload carrying `-0` rejected the command it had just accepted — and showed the owner CHECK still accepting values the row contract rejects. Both are closed: the compare canonicalises both sides through JSON, the database CHECK mirrors the owner token alphabet, the read-path repair returns storage's row after the attempt and passes through only a busy or locked write, and the insert-race and blocked-repair paths each have a regression test. A final read-only pass confirmed those fixes and closed its guard gaps: the busy classifier matches the whole `SQLITE_BUSY`/`SQLITE_LOCKED` family, and a non-contention repair failure, a lost abandon race, and the owner alphabet's accepted characters each have a test.

**Task 11 — Command endpoints and capability gating**

Status: complete and verified in `c585ccb`.

Files:

- Create `http/run-commands.ts`, `runtime/run-command-delivery.ts`
- Modify `http/server.ts`, `runtime/supervisor.ts`, `runtime/provider.ts`, `runtime/provider-execution.ts`, `runs/commands-service.ts`, `runs/commands-repository.ts`, `packages/contracts/src/event.ts`, `packages/contracts/src/run-command.ts`
- Test `http/server.test.ts`, `runtime-supervisor.test.ts`, `run-commands.test.ts`, `packages/contracts/test/event.test.ts`

Add `POST /api/runs/:id/commands`. Interrupt maps to cancel; steer/answer require capabilities. Emit `run.command.accepted` and `run.command.applied`; never equate acceptance with execution.

Verify: capability-off returns `409 COMMAND_UNSUPPORTED`; capability-on applies once; accepted command survives restart.

Implementation: the command routes live in `http/run-commands.ts`, registered like the SSE route. `POST` resolves the run first (`404`), classifies a missing kind as `400` and an unknown kind as `409 COMMAND_UNSUPPORTED`, then parses the documented submission contract and applies the gates in one order: interrupt, capability, interaction binding, submit. `interrupt` delegates to the existing `cancelRun` path and creates no durable row; it answers `{accepted:true,cancelled:true}` only when cancellation happened, `409 RUN_NOT_CANCELLABLE` when it did not, and `409 RUNTIME_UNAVAILABLE` without a supervisor. `steer` and `answer` require `run.provider_capabilities.mid_run_input === true`, compared on the run snapshot that becomes immutable once written. `answer` also requires a waiting interaction on the same run, and one transaction holds both the duplicate fence and the insert, so a second answer is refused while an earlier answer for that interaction is `accepted`, `claimed`, or `applied`. Acceptance emits `run.command.accepted` exactly once: `submit()` returns `{command, created}` from the insert result, so an idempotent replay - including after a restart - returns the stored row with `event_id:null` and no second event. Command payloads are strict per event type (`state` pinned to `accepted` or `applied`), built by two typed helpers so the two events cannot be interchanged; the command row stays the source of state.

`run.command.applied` belongs to the executor. `runtime/run-command-delivery.ts` drains accepted rows while the provider executes: claim is the single-delivery fence, the provider instance is the capability authority (`sendCommand` presence, not the activation-time run row), delivery is bounded by abort, stop, and `commandDeliveryTimeoutMs`, and apply plus its event share one transaction. A provider throw or an acknowledgement timeout is an unknown outcome and settles the claim as `expired`/`COMMAND_LEASE_EXPIRED` at once; it is never recorded as a rejection. Claims still held when delivery ends are expired by owner, while the supervisor's stale-claim sweep excludes its own owner and is rate-limited to once per half lease. `GET /api/runs/:id/commands` exposes durable command state, so rejected, expired, and abandoned outcomes are observable even though only accepted and applied emit events.

Verification: full source-only `pnpm check` passed 54 files / 1,596 tests with all workspace typechecks, lint, and formatting. `pnpm build` passed; Drizzle check passed; 14-file gitleaks found no leaks; `git diff --check` passed. Focused suites cover capability-off `409 COMMAND_UNSUPPORTED`, capability-on delivery and a single apply, replay and post-restart replay emitting one acceptance event, unknown run `404`, terminal run `409 COMMAND_RUN_TERMINAL`, unknown kind `409`, missing kind `400`, invalid payload `400`, command listing, interrupt mapping and refusal, runtime unavailability, answer binding, stale and duplicate and post-apply answer refusal, provider-without-seam rejection as `COMMAND_KIND_UNSUPPORTED`, provider throw and acknowledgement timeout settling as `expired`, stop completing with an in-flight delivery, cross-owner stale-claim expiry, the supervisor's own claim surviving the sweep, and the contracts payload matrix. Review gate: three thermos rounds ran over this range and each returned `FAIL`; every blocking finding was fixed and re-gated - the activation-time capability read that would have rejected first-attempt commands, unbounded delivery, a thrown delivery recorded as a rejection, an unobserved delivery task, a claim that could never reach a terminal state, a non-atomic apply/event pair, and the missing command read surface. The final delta that closed the last low and medium findings (inline claim expiry and the applied-answer fence) was verified by the parent's focused run and the full gate, not by another independent pass; that limitation is recorded rather than claimed as a clean verdict.

Deferred with this plan on record: an applied answer does not settle its interaction row - the status/response transition belongs to the interaction lifecycle in Tasks 12 and 14, and the durable plane guarantees only that one answer per interaction can be delivered; `rejected`, `expired`, and `abandoned` command events are not emitted (the read route and the command row carry those states); provider `sendCommand` cannot express a refusal, so a provider's explicit "no" and an unknown outcome are indistinguishable until Task 14 adds a typed ack; delivery remains a 250 ms per-active-run poll; and `supervisor.ts` is 1,080 lines after the delivery extraction, so the per-run lifecycle split remains a standalone refactor.

**Task 12 — Attention projection**

Status: implemented; verification recorded below after the review gate.

Files:

- Create `apps/web/src/lib/attention.ts`, `components/attention-inbox.tsx`
- Modify `work-graph-app.tsx`, `globals.css`
- Test `attention.test.ts`, `attention-inbox.test.tsx`

Derive needs-input, needs-approval, failed-retriable, completed-unseen from runs/interactions/selection. Do not persist a second status.

Verify: one scenario per state, stale working row ignored, deep link selects the node.

Implementation: `lib/attention.ts` is a pure derivation over the board graph - runs, interactions, node titles, the selected node, and locally acknowledged run ids - with no database column, no event, and no second status. A waiting interaction becomes `needs_approval` or `needs_input` only while its run is live, not terminal, not superseded by a newer attempt on the same node, and not past `lease_expires_at`; that last rule is what hides a working row whose executor stopped reporting. `failed_retriable` is the newest run on a node that a human must decide about: a reclaimed run, a `failed` run with a retriable classification, and a `failed` run whose classification is `unknown`, carrying `retry_reason` when the engine recorded one. `completed_unseen` is the newest completed run on a node that is neither selected nor acknowledged. Items sort approval, input, retry, completion, then by node title. `components/attention-inbox.tsx` is presentational: it renders the items, calls `onSelect(node_id)` when an item is clicked, and offers a dismiss control only for completions. `work-graph-app.tsx` derives the items on each render so the staleness judgment uses the current clock, and stores acknowledgements in component state, so they disappear on reload rather than becoming persisted truth.

Verification: full source-only `pnpm check` passed 56 files / 1,616 tests with all workspace typechecks, lint, and formatting; `pnpm build` passed; gitleaks found no leaks in any changed or new file; `git diff --check` passed. The web suite passed 12 files / 98 tests, with one scenario per `it`: each of the four states derived, a stale lease hidden, a superseded interaction and a superseded failure ignored, a reclaimed run and an unclassifiable failure offered as retries, a completion outside the 24-hour window ignored, selected and acknowledged completions hidden, a non-retriable failure producing nothing, ordering across all four kinds, the composed copy for input and retry, the deep link selecting the node, and dismissal offered only for a completion. Review gate: round one returned PASS from the correctness audit and FAIL from the quality review; the fixes closed the two high findings - white text on the near-white card, and UI copy living in the derivation layer instead of carrying structure - plus an unbounded completion history, dead exports, duplicated terminal-status lists, an untested newest-run rule, missing negative assertions, a frozen staleness clock, non-existent CSS tokens, and a mislabelled landmark. A focused round-two pass then reproduced three gaps the fixes left: `failed` with `retryability: "unknown"` still produced no item, the narrow rail advertised a count whose rows it hid, and retry and completion items repeated the node title in their accessible name. All three were fixed - unknown classification is offered as a retry, the inbox is hidden rather than half-rendered below 760 px until a compact drawer exists, and the parenthetical title is only added to request items - and the gate re-ran green. Deferred with this plan on record: a `useAttention` hook and a `Sidebar` component that would take derivation and acknowledgement state out of `Shell` and move acknowledgements into board context, merging the interaction and run passes into one run-driven loop, a compact attention drawer for the narrow rail, and a render tick so an idle page re-judges staleness without another update.

**Task 13 — Run console**

Status: implemented; verification recorded after the review gate.

Files:

- Create `apps/web/src/components/run-console.tsx`, `apps/web/src/lib/run-events.ts`
- Modify `node-workspace.tsx`, `lib/api.ts`, `globals.css`
- Test `run-console.test.tsx`

Render replayed and live events, tool pairs, usage, retry history, and capability-gated controls.

Verify: replay then live without duplicates; unsupported steer displays its reason.

Implementation: `lib/run-events.ts` holds the projections - `mergeRunEvents` dedupes by event id so a replay frame that the live stream repeats renders once, `pairToolCalls` folds `tool.started` and `tool.finished` into one row keyed by `tool_call_id`, `buildTimeline` emits tool rows and single events in id order, `derivedRunStatus` folds lifecycle events over the loaded snapshot, `appliedCommandId` reports the applied command, `steerCapabilityReason` reads `provider_capabilities.mid_run_input`, and `usageEntries` keeps only finite numeric usage values. `components/run-console.tsx` opens the board stream through an injectable subscriber: the default subscribes to `/api/engine/events` and registers listeners for every type in `eventTypeSchema.options`, because named SSE frames never reach `onmessage`. The URL carries no client cursor - EventSource resends `Last-Event-ID`, the engine replays from it, and a fixed `after=0` cannot stall behind the replay batch limit - and the web proxy preserves the query string, forwards the cursor, and keeps the stream open with the client's signal instead of a request timeout. The console shows the derived status and attempt, retry history (`retry_of_run_id` and `retry_reason`), usage, the event timeline labelled with each provider message, and controls: a steer field that is disabled with a visible reason when the run is finished, inactive, or lacks mid-run input, and an interrupt button gated on the derived status. Sending persists a durable command through `POST /api/runs/:id/commands` and reports it as accepted and awaiting the executor until `run.command.applied` arrives; acceptance is never presented as execution. `node-workspace.tsx` renders the console under the work panel for work nodes.

Verification: full source-only `pnpm check` passed 57 files / 1,624 tests with all workspace typechecks, lint, and formatting; `pnpm build` passed; gitleaks found no leaks in any changed or new file; `git diff --check` passed. The web suite passed 13 files / 106 tests: replay-then-live rendering each event once, tool pairing into a single row, the capability-off reason with the steer field disabled, the steer submission payload, an accepted command reported as awaiting the executor, interrupt switching off once the stream reports completion, usage and retry history, and the proxy forwarding the event-stream query string and `Last-Event-ID` with an SSE accept header. Review gate: one combined correctness and quality pass returned FAIL with six findings, all fixed and re-gated - a blocker where the web proxy rebuilt the upstream URL from path segments alone and dropped `board_id`, so the stream would have 400'd in a real browser while the injected-subscriber tests stayed green; a 15-second fetch timeout and a missing `Last-Event-ID` forward that together made a long-lived stream impossible; a hardcoded `after=0` cursor that replays forever behind the engine's 100-event batch and stalls the live tail; run status, usage, and the interrupt control frozen at page load while events flowed; a 201 acceptance presented as delivery rather than a durable command that may never be applied; and an untested real stream path with the payload summary left unused. The proxy now preserves the query string, forwards the cursor, streams with the client's signal, and accepts `text/event-stream`; the console relies on `Last-Event-ID` instead of a client cursor, folds lifecycle events over the snapshot for status, refreshes once on a terminal event, shows the accepted command with its awaiting-or-applied state, and labels each row with the provider's own message.

Deferred with this plan on record: board-scope events with `run_id: null` (assistant and tool activity may be attached to the node instead) are not folded into a run timeline; the timeline keeps a fixed 260 px height; and the console does not yet let a human answer an interaction, which is the dialog surface Task 14 introduces.

### Phase 5D — Adapter contract and ACP follow-up

**Task 14 — Capability manifest**

Status: implemented; verification recorded after the review gate.

Files:

- Modify `runtime/provider.ts`, `providers/hermes/discovery.ts`, `providers/hermes/provider.ts`
- Test `providers/provider-contract.test.ts`, `providers/hermes-provider.test.ts`, `providers/hermes-discovery.test.ts`, `server-runtime.test.ts`

Advertise transport, protocol version, source liveness, session identity, exact resume, resume fallback, steering, interrupt, permission prompts, question prompts, plan dialogs, elicitation, usage, cost, context window, structured activity, and access modes. Snapshot the capabilities on the run. Completion must come from a provider terminal record; prompt acceptance, delivery, and receipt remain distinct. Dialog resolution is first-writer-wins and auditable.

Verify: unsupported steer is rejected before spawn; snapshot records the strict manifest; a stale dialog answer is rejected; capability-off UI controls show a reason.

Implementation: `runtime/provider.ts` owns `providerCapabilityManifestSchema` - seventeen required fields, strict, with access modes drawn from a closed alphabet - plus `parseProviderCapabilityManifest`, which fails closed with a non-retriable `invalid_provider_capabilities` reason instead of writing a partial manifest. Hermes advertises its real surface: a one-shot stream-json transport at `tier2-v1`, verified source liveness (the binary was executed to read its help), session identity and exact resume with no fallback, interrupt, structured activity, usage, and `workspace_write` access, while steering, permission and question prompts, plan dialogs, elicitation, cost, and a context window are advertised as absent rather than assumed. The provider constructor strips the legacy keys, parses the manifest, and refuses a snapshot whose `mid_run_input` alias disagrees with `steering`, so the HTTP gate and the executor cannot disagree about whether guidance can be delivered. The snapshot written onto the run carries the parsed manifest plus `tier`, `streaming`, and the alias. Completion still comes only from the provider terminal record; a command's accepted, claimed, and applied states stay in the durable store, and an answer against an interaction that already moved off `waiting` is refused.

Verification: full source-only `pnpm check` passed 58 files / 1,637 tests with all workspace typechecks, lint, and formatting; `pnpm build` passed; gitleaks found no leaks in any changed or new file; `git diff --check` passed. New coverage: the complete manifest parses, a missing capability, an invented capability, an out-of-alphabet access mode, an empty access-mode list, cost without usage, and exact resume without session identity are each rejected, the parser fails closed with a non-retriable reason, a snapshot whose alias disagrees with `steering` is rejected, the Hermes snapshot carries the full manifest, an incomplete profile is rejected at construction, and the integration run persists the manifest on the run row. Review gate: one correctness and coherence pass returned PASS with five findings; the three mediums were closed - validation now runs at the snapshot write boundary in `provider-execution` rather than only in the Hermes constructor, the schema rejects the contradictory pairings readers depend on, and a constructor test now fails if the parse is removed. The two lows are recorded rather than hidden: the advertised breadth is still asserted from `--help` flags plus a version string rather than from an observed probe run, and no consumer outside the engine and the console reads the new fields yet.

Deferred with this plan on record: the adapter's breadth claims are not probe-verified, so Task 15's live gate is what upgrades them from asserted to observed; `access_modes` is advertised but not yet enforced by a workspace policy; and the web console still reads only `mid_run_input`, which the boundary check keeps equal to `steering`.

**Task 15 — ACP follow-up, live gate**

Status: verified on the connected home, 2026-11-30. A live turn, a tool call, a terminal usage record, exact-id resume, and mid-turn cancellation were all measured against `~/.hermes` with the gateway lock and state redirected to scratch. Steering has no ACP method; no permission prompt was raised for a shell command. A fresh isolated home still needs an operator-seeded credential.

Files:

- Extended `apps/engine/test/spikes/hermes-acp/probe.py` (`--prompt`, `--resume-check`, `--cancel-after`, notification and orphan recording)
- Appended `docs/research/hermes-transport.md`

Observed: against `~/.hermes` the turn answered `READY` in 6.23 s with `end_turn` and a `usage` object on the reply; a Bash request produced `tool_call`/`tool_call_update` records with no `session/request_permission`; `session/cancel` yielded `stopReason: "cancelled"` and left no process behind. A fresh isolated home still failed admission (`admitted_turn_failed`).

Only after separate operator authorization, add a prompt to a disposable isolated home and measure: deterministic result, list/resume after a persisted turn, steer, input request, cancel cleanup, orphan processes.

No production path changes. The handshake already proves metadata; this gate proves execution.

**Task 16 — Claude stream-json live gate**

Status: verified 2026-11-30. A live turn (exit 0, real usage and cost, two tool results), partial streaming (52 deltas), the `init` capability array, exact-id resume, queued mid-run input, and an `interrupt` control request settling as `aborted_streaming` were all measured. A question or MCP elicitation and the context-window value remain unmeasured; the bidirectional transport is not expressible in the current manifest enum.

Files:

- Create `apps/engine/test/spikes/claude-stream-json/probe.py`
- Append `docs/research/zclaude.md`
- Modify `docs/adapters/claude.md`

Only after separate operator authorization, run one bounded scratch-workspace turn and measure: exact wire records, partial messages, terminal result, exact session-id resume, mid-run input, one safe permission prompt, one supported question/elicitation, interruption, usage/cost/context presence, and cleanup. Do not screen-scrape and do not preload code into Claude Code.

No production path changes. CLI help and source inspection do not satisfy this gate.

**Task 17 — Conformance matrix**

Status: published 2026-11-30. The matrix records three rows - Hermes stream-json (fixture-verified, live gate pending), Hermes ACP (live-verified), and Claude stream-json (live-verified) - each with its transport, protocol version, per-capability evidence, unsupported actions, completion evidence, and fixtures. `apps/engine/test/providers/capability-conformance.test.ts` fails when a manifest claims a capability the adapter has no seam for, and when a transport value the schema cannot express appears.

Review gate (thermos, 2026-11-30): the security pass returned FAIL and the quality pass PASS. Fixed: the Claude probe recursively deleted a user-supplied workspace (it now refuses a non-empty path unless `--delete`, deletes only a directory it created, and kills its process group on timeout); both probes now report descendants of the processes they launched instead of inferring cleanliness from an argv match; the ACP probe stops the gateway it daemonizes for a home it owns and reports, without touching, a populated home's gateway; the snapshot boundary persists the validated rebuild rather than the object the adapter handed over, so `tier`/`streaming` are type-checked and the alias cannot slip through; the duplicated constructor coherence check was removed in favour of that one boundary; Hermes Tier 2 now advertises `source_liveness: "unverified"` because only `--help` was read; and the conformance assertions read the schema enum and name each dialog flag instead of restating constants. Recorded debt: the two probes repeat their read loop, and the Claude streaming modes still hardcode `--max-turns 4`.

Files:

- Modify `docs/adapters/hermes.md`
- Modify `docs/adapters/claude.md`
- Create `docs/adapters/conformance.md`

List transport, protocol version, capabilities, source liveness, unsupported actions, prompt/dialog lifecycles, completion evidence, and fixtures. A test fails when a provider advertises a capability it does not implement.

---

## 8. Validation

Per task: focused test plus typecheck.

Phase gates:

- 5A: migration fixture counts, graph equivalence, old column route, stage/work invariants, `pnpm check`.
- 5B: stage settings E2E, inherited policy E2E, interstitial insert E2E.
- 5C: command idempotency, restart recovery, capability rejection, attention states, console replay/live.
- 5D: strict capability contract, source-liveness degradation, stale dialog rejection, ACP and Claude live gates only if separately authorized, conformance matrix.

Every result names the revision and surface it ran against. No live provider run is implied by this plan.

---

## 9. Risks

| Risk                                                         | Mitigation                                                                  |
| ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Stage/work union loses board semantics                       | Keep `ColumnView` as a projection and test legacy board equivalence         |
| Interstitial nodes become "hidden"                           | Between-stages rail plus graph visibility; never silently attach to a stage |
| Id collisions during backfill                                | Explicit collision map and abort-on-mismatch                                |
| Policy duplicated during transition                          | Reads switch to stage nodes; columns table is read-only then dropped        |
| Existing API clients break                                   | Keep `column_id` and `/api/columns` aliases for one window                  |
| ACP looks smoother than stream-json but hides turn semantics | Keep stream-json default; live gate before adoption                         |
| Command plane becomes a second lifecycle                     | Commands are children of a run; run status stays authoritative              |

---

## 10. Decisions

| #   | Decision                                                              | Status                                                     |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------- |
| D1  | One persisted `Node`; stage is `kind = "stage"`                       | Accepted — ADR `0001-node-as-stage`; Tasks 1-2 implemented |
| D2  | Columns are a read projection over stage nodes                        | Proposed                                                   |
| D3  | Work nodes inherit stage policy; explicit overrides only              | Proposed                                                   |
| D4  | Interstitial work nodes use `stage_node_id = null`                    | Proposed                                                   |
| D5  | Expand/backfill/project/contract migration, not a destructive rewrite | Proposed                                                   |
| D6  | Runs remain the execution object; no parallel session table           | Proposed                                                   |
| D7  | Durable command plane, capability-gated                               | Proposed                                                   |
| D8  | Attention is derived, not stored                                      | Proposed                                                   |
| D9  | Hermes stays on stream-json; ACP optional after live gate             | Settled by spike for now                                   |

---

## 11. First slice

Task 1 and Task 2: define the node/stage contracts and add the expand migration. No UI behavior changes, no data deleted, and the legacy column path remains valid.
