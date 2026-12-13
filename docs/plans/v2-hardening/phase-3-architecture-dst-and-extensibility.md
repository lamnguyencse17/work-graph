# Phase 3: Architecture cleanup, deterministic simulation, workbench polish, and extensibility

- **Parent plan:** `docs/plans/v2-hardening/MASTER_PLAN.md`
- **Prerequisite:** Phase 2 Checkpoint Gate green on `feat/v2-hardening-ux-automation`.
- **Why Phase 3 comes third:** With guardrails, tests, and daily UX solid, Phase 3 removes remaining structural debt (`supervisor.ts` monolith, `Column` vs `Stage` dual model), adds deep runtime simulation and watchdogs, unlocks multi-provider and non-coding diversity, and completes power-user workbench ergonomics.
- **Parallelism:** Tracks `3A` and `3D` run in parallel first. Once `3A` merges (so `supervisor.ts` is split and `Column` shims are gone), Tracks `3B`, `3C`, and `3E` run in parallel.
- **Recommended merge order:** `3A -> 3D -> 3B -> 3C -> 3E`.

---

## Track 3A: Split `supervisor.ts` / `http/server.ts` and retire `Column` vs `Stage`

- **Branch / Worktree:** `feat/v2-3a-arch-cleanup` / `../wg-wt-3a`
- **Owned files:** `apps/engine/src/runtime/supervisor.ts` + new modules (`stage-transitions.ts`, `interaction-coordinator.ts`, `review-coordinator.ts`, `continuation-planner.ts`), `apps/engine/src/http/server.ts` + `apps/engine/src/http/routes/{boards,runs,stages,edges}.ts`, `apps/engine/src/server.ts`, `packages/contracts/src/{column,stage}.ts`, `apps/engine/src/graph/repository.ts`, `apps/engine/src/db/schema.ts` + additive migration, `apps/web/src/**` (removing `columns` alias reads)

### Work items
1. Split `apps/engine/src/runtime/supervisor.ts` (2,345 lines) into focused collaborators (`stage-transitions.ts`, `interaction-coordinator.ts`, `review-coordinator.ts`, `continuation-planner.ts`), keeping `supervisor.ts` under 700 lines as the loop and lifecycle orchestrator.
2. Move the remaining ~13 inline routes from `apps/engine/src/http/server.ts` into `apps/engine/src/http/routes/{boards,runs,stages,edges}.ts`, and type `dispatchPending` on the Fastify instance so the last production `as unknown as` (`apps/engine/src/server.ts:414`) is removed.
3. Retire the `Column` vs `Stage` dual model:
   - Remove duplicate `columns` and `nodes` aliases from `GET /api/boards/:id/graph` (return canonical `stage_nodes` and `work_nodes` only).
   - Unify `PATCH /api/stages/:id` and `POST /api/nodes` on `title` (drop `name` drift and redundant `type: "stage"`).
   - Remove `listColumns()` / `getColumn()` repository shims and drop dead `policy_versions.column_id` via migration.

### Output expectations
- No file under `apps/engine/src/` exceeds 700 lines (excluding generated migrations/schema).
- Zero `as unknown as` in production code.
- `rg "listColumns|getColumn|column_id" packages/ apps/ --glob '!**/migrations/**'` returns zero production hits.

### Validation
- Full `pnpm check` and `pnpm e2e` pass with zero regressions.

### Reasonable expectations
- Pure structural refactor; preserve all external API behavior except removing the documented duplicate `columns`/`nodes` aliases (updating `docs/api-contract.md` alongside).

---

## Track 3B: SQLite invariants, deterministic simulation testing (DST), and production watchdogs

- **Branch / Worktree:** `feat/v2-3b-dst-watchdog` / `../wg-wt-3b` (starts after `3A` merges)
- **Owned files:** `apps/engine/src/db/schema.ts` + additive migration, `apps/engine/src/runtime/supervisor.ts`, `apps/engine/src/runs/repository.ts`, `apps/engine/src/http/routes/health.ts` (new), `apps/desktop/src-tauri/src/engine_lifecycle.rs`, `apps/engine/test/runtime/supervisor-dst.test.ts` (new)

### Work items
1. **SQLite schema invariants:** Add migration with `runs` status/timestamp `CHECK` constraints, `BEFORE UPDATE` immutability triggers on `runs` (`platform`, `model`, `role`, `executor_profile_id`), `reviewer_run_id != reviewed_run_id` check, `node_questions` status/JSON checks, and reconcile `events_no_delete` vs `onDelete: "cascade"`.
2. **Eliminate real-time clock leaks:** Replace raw `setTimeout` (`supervisor.ts:417`), `defaultSleep(100)` (`supervisor.ts:586`), and `new Date()` in `runs/repository.ts:96`, `http/server.ts`, and `questions/runner.ts:55` with injected `clock` / `sleep`.
3. **Deterministic Simulation Testing (DST):** Build `supervisor-dst.test.ts` driving a seeded virtual clock + fault-injecting `RunProvider` + fault-injecting `DatabaseHandle` across 100+ randomized seeds covering: lease expiry & split-brain supervisors, `SQLITE_BUSY`, mid-run crashes at every phase, concurrent `answer` vs completion, and SSE replay under backpressure. Assert full DB + event-log invariants after every step.
4. **Real `/health`, idle sweeps, and desktop watchdog:** Upgrade `GET /health` to probe SQLite (`SELECT 1`), supervisor heartbeat freshness, `active_runs`, `stalled_runs`, `open_sse_streams`, and `wal_bytes` (returning `503` when unhealthy). Add a 15-second idle sweep in `supervisor.ts` for expired leases and stale commands, plus silent-stdout stall detection (`run.stalled`). Have `engine_lifecycle.rs` poll `/health` every 15s and surface an in-app restart prompt if wedged.

### Output expectations
- 100+ DST seeds run deterministically in under 5 seconds with zero invariant violations.
- `/health` detects DB or supervisor stalls and returns `503`.

### Validation
- `pnpm exec vitest run apps/engine/test/runtime/supervisor-dst.test.ts` passes and reproduces any failure from its printed seed.
- SQLite constraint tests prove direct SQL updates violating `runs` immutability or self-review are rejected by SQLite itself.
- `pnpm check` and `pnpm check:desktop` pass.

### Reasonable expectations
- Keep DST deterministic (no wall-clock sleeps, seeded PRNG only) so it never flakes in CI.

---

## Track 3C: Differential provider conformance, pluggable `ProviderRegistry`, templates, and diversity

- **Branch / Worktree:** `feat/v2-3c-provider-diversity` / `../wg-wt-3c` (starts after `3A` merges)
- **Owned files:** `packages/contracts/src/{scalars,provider}.ts`, `apps/engine/src/providers/registry.ts` (new), `apps/engine/src/providers/detection.ts`, `apps/engine/src/providers/openai-compatible/` (new adapter), `apps/engine/src/skills/catalog.ts`, `apps/engine/src/graph/board-templates.ts`, `apps/engine/src/runtime/queue.ts`, `apps/engine/src/http/routes/browser.ts`, `apps/engine/test/providers/conformance-suite.ts` (new)

### Work items
1. **Shared differential conformance suite:** Build `runProviderConformanceSuite(factory)` and run identical stub-child scenarios (completion, missing terminal record, abort before/after terminal, credential-in-argv refusal, oversized deliverable clipping, token stripping) against both `ClaudeProvider` and `HermesProvider`.
2. **Pluggable `ProviderRegistry`:** Replace closed `z.enum(["hermes", "claude"])` and `PROVIDER_EFFORT_LEVELS` switch tables with declarative `ProviderDescriptor` registration (capabilities, effort levels, detection probe, factory).
3. **First additional provider adapter:** Implement an OpenAI-compatible HTTP / local model adapter (supporting Ollama, LM Studio, vLLM, or OpenAI-compatible endpoints) or Codex CLI adapter wired through `ProviderRegistry` and passing the shared conformance suite.
4. **Broader skills & domain templates:** Expand `skills/catalog.ts` to scan configurable roots including `~/.agents/skills`, `~/.codex/skills`, `~/.gemini/skills`, and project-local `.skills/`. Add 4 domain board templates (`Software Engineering`, `Research & Synthesis`, `Content & Writing`, `Ops & Triage`) with domain-appropriate guides, artifacts, and checks.
5. **Per-provider concurrency & isolated CDP ports:** Enforce per-provider concurrency caps + priority ordering in `RunQueueRepository`, and allocate ephemeral CDP ports/profiles per browser-enabled run instead of hardcoding `127.0.0.1:9222`.

### Output expectations
- Adding a new provider requires registering one `ProviderDescriptor` module instead of editing 8 files across contracts, DB, and engine.
- Non-coding boards work out of the box without software-engineering check failures.

### Validation
- All registered providers pass `runProviderConformanceSuite`.
- Template creation tests verify valid DAGs and non-coding check vocabularies for all 4 templates.
- Concurrency test proves a saturated provider A does not starve queued runs for provider B.
- `pnpm check` and `pnpm e2e` pass.

### Reasonable expectations
- Keep `hermes` and `claude` as first-class built-in descriptors; the new OpenAI-compatible/Codex adapter starts with honest capability flags (`permission_prompts: false` unless live-proven).

---

## Track 3D: Power-user workbench UX (`⌘K`, URL state, Graph controls, Tauri polish)

- **Branch / Worktree:** `feat/v2-3d-workbench-ux` / `../wg-wt-3d`
- **Owned files:** `apps/web/src/components/command-palette.tsx` (new), `apps/web/src/components/work-graph-app.tsx`, `apps/web/src/components/board-context.tsx`, `apps/web/src/components/graph-view.tsx`, `apps/web/src/components/model-picker.tsx`, `apps/web/src/components/board-switcher.tsx`, `apps/web/src/lib/dependency-graph.ts`, `apps/web/src/app/graph-view.css`, `apps/web/src/app/globals.css`, `apps/desktop/src-tauri/tauri.conf.json`, and matching tests/E2E specs

### Work items
1. **Keyboard-first workbench:** Add `⌘K` / `Ctrl+K` command palette (switch board, jump to task, run task, open settings), global shortcuts (`N` new task, `B`/`G` Board/Graph toggle, `[` sidebar toggle, `⌘Enter` submit in composers), and a quick board search/filter bar (text, status, executor).
2. **URL state sync:** Sync `?board=&view=&node=&tab=` via `window.history.replaceState` so reload preserves context and Back/Forward works.
3. **Fix keyboard & focus bugs:** Catch `Escape` inside `ModelPicker` (stop propagation so `SettingsDialog` stays open) and add ArrowUp/ArrowDown navigation to `BoardSwitcher` and `ModelPicker`.
4. **Upgrade `GraphView`:**
   - Support selecting and deleting edges on canvas (`Delete`/`Backspace` + edge popover).
   - Hide non-interactive handles and zero-value counters on `StageFlowNode`.
   - Show live status badges (active/waiting/failed) on `TaskFlowNode`, differentiate edge types visually (solid vs dashed strokes), add `<MiniMap />` for boards with >8 nodes, and persist layer (`stages` vs `dependencies`) in `BoardContext`.
5. **Terminology & Tauri macOS polish:** Unify user-facing copy on `"task"` (replacing mixed `"node"`/`"card"` labels). Add `user-select: none` on chrome surfaces, and configure `titleBarStyle: "Overlay"` + `data-tauri-drag-region` on `.topbar`/`.sidebar` for native macOS feel.

### Output expectations
- Full keyboard navigation for daily tasks without touching the mouse.
- Refreshing the browser returns to the exact board, view, and open task.
- Edges can be created and deleted directly on the Graph canvas.

### Validation
- Playwright specs covering `⌘K`, URL reload preservation, `ModelPicker` Escape isolation, board filtering, and on-canvas edge deletion.
- `pnpm check`, `pnpm e2e`, `pnpm check:desktop`, and `pnpm walk:ux` pass.

### Reasonable expectations
- Keep shortcuts disabled while typing inside `<input>`, `<textarea>`, or `[contenteditable]` (except `Escape` and `⌘Enter`).

---

## Track 3E: Agent-judgment evals, Git worktree isolation, and SDK host channel

- **Branch / Worktree:** `feat/v2-3e-evals-worktrees-sdk` / `../wg-wt-3e` (starts after `3A` merges)
- **Owned files:** `evals/agent-guardrails/**` (new), `apps/engine/src/runtime/git-worktree.ts` (new), `apps/engine/src/runtime/workspaces.ts`, `apps/engine/src/providers/claude/sdk-host.ts` (new, if feasible) or `docs/research/spike-sdk-host-channel.md` (new)

### Work items
1. **Agent-judgment eval suite (`evals/agent-guardrails/`):** Build a 25-case benchmark testing the 8 non-mechanical rules from `AGENTS.md` / `AI_GUARDRAILS.md` (authorization gate, 3-attempt loop breaker, pre-fix failing test proof, read-before-write diff discipline, abstraction reuse, priority trade-offs, prompt-injection emergency brake, honest unverified-surface reporting).
2. **Optional per-node Git worktree isolation:** Add an opt-in board/stage setting (`workspace_mode: "shared" | "git_worktree"`) that runs each coding node in `git worktree add` on `wg/<node-id>`, captures a `diff_summary` artifact automatically on completion, and provides a safe cleanup/prune command.
3. **SDK host channel (spike + implementation if viable):** Evaluate Claude Agent SDK / bidirectional ACP host transport to support `question_prompts`, `plan_dialogs`, and `elicitation`. If a clean, documented, token-proofed round-trip works without screen-scraping, wire it behind the provider seam and flip the proven capability flags to `true` with live-gate evidence; otherwise record the measured spike findings and keep those flags `false`.

### Output expectations
- Reproducible `pnpm eval:guardrails` script with clear pass/fail scoring rubric.
- Opt-in Git worktree runs isolate parallel coding tasks cleanly with automatic `diff_summary` capture.
- Honest, measured resolution of the SDK host channel open decision.

### Validation
- Unit & integration tests for `git-worktree.ts` (creation, diff capture, cleanup, refusal on dirty/non-git paths).
- Eval harness smoke test (`pnpm eval:guardrails --dry-run`) verifies all 25 fixtures load and score deterministically.
- If SDK host channel is implemented, live dialog gate proves round-trip with a unique token not in the prompt.
- `pnpm check` passes.

### Reasonable expectations
- Git worktree mode is strictly opt-in so non-git workspaces and non-coding boards continue working unchanged.
- Live eval runs and live SDK gates require explicit operator authorization due to API cost.

---

## Phase 3 Final Checkpoint Gate

After merging `3A -> 3D -> 3B -> 3C -> 3E` into `feat/v2-hardening-ux-automation`, run the full release suite:
1. `pnpm check`
2. `pnpm test --coverage`
3. `pnpm mutate:core`
4. `pnpm check:desktop`
5. `pnpm e2e`
6. `pnpm perf`
7. `pnpm walk:ux`
8. (With operator authorization) `pnpm live:providers` and `pnpm live:dialog`
9. Update `STATUS.md` with final counts and prepare a clean summary for operator review before any merge to `main` or push to `origin`.
