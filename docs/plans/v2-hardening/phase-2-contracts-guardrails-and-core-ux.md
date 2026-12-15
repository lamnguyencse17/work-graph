# Phase 2: Structural guardrails, test depth, core UX craft, and frictionless approvals

- **Parent plan:** `docs/plans/v2-hardening/MASTER_PLAN.md`
- **Prerequisite:** Phase 1 Checkpoint Gate green on `feat/v2-hardening-ux-automation`.
- **Why Phase 2 comes second:** With critical bugs and token leaks closed, Phase 2 locks down contracts, lint/CI boundaries, test coverage, daily UI ergonomics, and repetitive approval friction so agents cannot silently re-introduce regressions.
- **Parallelism:** Tracks `2A`, `2B`, and `2D` run in parallel immediately. Tracks `2C` and `2E` start in parallel and rebase on `2A` once shared HTTP schemas land.
- **Recommended merge order:** `2A -> 2B -> 2D -> 2E -> 2C`.

---

## Track 2A: Shared HTTP contracts, branded IDs, and generated SQLite enum checks

- **Branch / Worktree:** `feat/v2-2a-shared-contracts` / `../wg-wt-2a`
- **Owned files:** `packages/contracts/src/scalars.ts`, `packages/contracts/src/http.ts` (new), `packages/contracts/src/index.ts`, `packages/contracts/test/*`, `apps/engine/src/http/schemas.ts`, `apps/engine/src/db/schema.ts`, `apps/engine/src/db/sql-enum.ts` (new), `apps/engine/src/providers/shared/environment.ts` (new), `apps/engine/src/providers/{claude,hermes}/environment.ts`, `apps/web/src/lib/types.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/lib/board-stream.ts`

### Work items
1. Move all HTTP request/response Zod schemas from `apps/engine/src/http/schemas.ts` into `packages/contracts/src/http.ts`. Delete duplicated DTO interfaces in `apps/web/src/lib/types.ts` and `apps/web/src/lib/api.ts`, resolving all 4 active drifts (`role_efforts`, `fresh_session`, legacy `column_id`, required `workflow_state`).
2. Validate responses in `apps/web/src/lib/api.ts` and SSE frames in `apps/web/src/lib/board-stream.ts` with Zod `safeParse()` instead of `as T` / `as Event`.
3. Convert `BOARD_STATE_EVENTS` in `board-stream.ts` to an exhaustive `Record<Event["type"], boolean>` map so adding a new event forces a compile-time decision.
4. Add Zod `.brand<...>()` types for `BoardId`, `NodeId`, `StageNodeId`, `RunId`, `CommandId`, `EventId`, and `InteractionId` in `packages/contracts/src/scalars.ts`.
5. Add `sqlIn(column, schema.options)` in `apps/engine/src/db/sql-enum.ts` to generate Drizzle `CHECK` enum lists from `@work-graph/contracts` instead of hardcoding SQL string lists in `schema.ts`.
6. Deduplicate `isRecord` into `@work-graph/contracts` and extract shared `stripEngineEnvironment()` into `apps/engine/src/providers/shared/environment.ts`.

### Output expectations
- Zero hand-duplicated HTTP DTOs in `apps/web`.
- Zero unvalidated `as T` network casts in `api.ts` or `board-stream.ts`.
- Swapping `BoardId` and `NodeId` fails `tsc --noEmit`.

### Validation
- `@ts-expect-error` type tests in `packages/contracts/test/brands.test.ts`.
- Unit tests in `apps/web/test/` proving malformed HTTP/SSE payloads are rejected cleanly.
- `pnpm check` and `pnpm e2e` pass.

### Reasonable expectations
- Branded IDs will touch many function signatures; keep the diff strictly type-level with zero behavioral changes.

---

## Track 2B: Type-aware ESLint, architectural boundaries, CI, hooks, and toolchain pinning

- **Branch / Worktree:** `feat/v2-2b-eslint-ci-hooks` / `../wg-wt-2b`
- **Owned files:** `eslint.config.mjs`, `tsconfig.base.json`, `package.json`, `scripts/check-invariants.mjs` (new), `.github/workflows/ci.yml` (new), `lefthook.yml` (new), `.node-version` (new), `apps/desktop/src-tauri/rust-toolchain.toml` (new), `knip.json` (new), plus minimal fixes where new lint rules flag existing code

### Work items
1. Enable `tseslint.configs.strictTypeChecked` with `parserOptions: { projectService: true }`, enforcing `no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`, and `consistent-type-imports`. Add `noImplicitReturns` and `verbatimModuleSyntax` to `tsconfig.base.json`.
2. Add `eslint-plugin-react-hooks`, `eslint-plugin-jsx-a11y`, and `eslint-plugin-drizzle` (`enforce-delete-with-where`, `enforce-update-with-where`).
3. Add `eslint-plugin-boundaries` (enforcing `contracts -> graph -> workflow -> engine` and blocking `apps/web` from importing `apps/engine/src/**`) and `no-restricted-syntax` rules banning `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`, and `setInterval` in `apps/web/src/components/**`.
4. Add `knip` for dead-code/unused-export detection and `scripts/check-invariants.mjs` enforcing: no banned deps (`pg`, `redis`, `ioredis`, `next-auth`, `kafkajs`), no `.hermes/kanban` references, no tracked `.env` files, and Fastify route-reflection check (every non-`/health` mutating route enforces auth/Origin + Zod).
5. Add `.github/workflows/ci.yml` (parallel jobs: lint/typecheck/invariants, unit + coverage, e2e, perf, macOS desktop `cargo fmt/clippy/test`, `pnpm audit --prod`), `lefthook.yml` (fast pre-commit format/lint, pre-push typecheck), `.node-version`, `package.json#engines`, and `rust-toolchain.toml`.

### Output expectations
- Every mechanical rule in `AGENTS.md` and `SECURITY.md` is enforced automatically by lint, static script, or CI.
- All 26 production `switch` statements are exhaustively checked.

### Validation
- Plant one violation of each rule (floating promise, `dangerouslySetInnerHTML`, cross-boundary import, non-exhaustive switch, banned dependency) and verify `pnpm lint` / `check-invariants.mjs` fails by name; revert probes.
- `pnpm check` and `pnpm knip` pass.

### Reasonable expectations
- Fix real violations flagged by `strictTypeChecked` and `react-hooks`; do not add `eslint-disable` comments to silence them.

---

## Track 2C: Test depth (Rust, `api.ts`, `fast-check`, coverage floors, and Stryker mutation gate)

- **Branch / Worktree:** `feat/v2-2c-test-depth` / `../wg-wt-2c`
- **Owned files:** `apps/desktop/src-tauri/src/engine_lifecycle.rs` (`#[cfg(test)]`), `apps/desktop/src-tauri/src/main.rs` (`#[cfg(test)]`), `apps/web/test/api.test.ts` (new), `apps/web/e2e/dependency-canvas.spec.ts`, `apps/engine/test/providers/claude-factory.test.ts`, `packages/contracts/test/index.test.ts`, `packages/graph/test/properties.test.ts` (new), `packages/workflow/test/properties.test.ts` (new), `packages/contracts/test/security-properties.test.ts` (new), `vitest.config.ts`, `stryker.config.mjs` (new), `package.json`

### Work items
1. Add Rust unit tests (`#[cfg(test)]`) in `engine_lifecycle.rs` and `main.rs` covering `EngineConfig::from_env`, token redaction in `Debug`, `probe_health` against a mock TCP listener, `two_free_ports`, and graceful `SIGTERM` shutdown.
2. Add `apps/web/test/api.test.ts` testing request serialization, headers, `ApiError` parsing, and Zod response validation without mocking `api.ts`.
3. Install `fast-check` and write property suites for:
   - `packages/graph`: DAG cycle rejection, topological order validity, ready-set soundness.
   - `packages/workflow` + `providers/shared/tools.ts`: `(platform x profile x tool_permissions x lane_access)` matrix invariants (read-only never writes, no-network never grants network, deny beats allow).
   - `packages/contracts/src/security.ts`: nested JSON credential detection at arbitrary depths.
4. Replace all three `waitForTimeout` calls in `apps/web/e2e/dependency-canvas.spec.ts` with deterministic Playwright state waits.
5. Tighten weak assertions in `claude-factory.test.ts:140,275`, `node-question-panel.test.tsx:147`, and update `packages/contracts/test/index.test.ts` to cover all contract modules.
6. Install `@vitest/coverage-v8` with measured ratchet-only coverage floors on `packages/*` and `apps/engine/src/runtime/`.
7. Add `stryker.config.mjs` + `pnpm mutate:core` targeting `packages/graph/src/`, `packages/workflow/src/validate-transition.ts`, and `apps/engine/src/providers/shared/tools.ts`, reporting both mutation score and unreached mutant count.

### Output expectations
- Zero `waitForTimeout` calls in `apps/web/e2e/`.
- Rust unit tests pass in `cargo test`.
- `pnpm mutate:core` achieves >=85% mutation score with unreached mutant count reported.

### Validation
- `pnpm check`, `pnpm test --coverage`, `pnpm mutate:core`, `pnpm check:desktop`, `pnpm e2e`.

### Reasonable expectations
- Keep `fast-check` suites under 3 seconds total in `pnpm test` (200 draws per property). Run `pnpm mutate:core` on demand and in nightly/weekly CI rather than every pre-commit.

---

## Track 2D: Core UI/UX craft (`NodeCard`, `RunConsole`, `NodeWorkspace`, `StageSettingsForm`)

- **Branch / Worktree:** `feat/v2-2d-core-ux` / `../wg-wt-2d`
- **Owned files:** `apps/web/src/components/node-card.tsx`, `apps/web/src/components/board-view.tsx`, `apps/web/src/components/node-workspace.tsx`, `apps/web/src/components/node-work-panel.tsx`, `apps/web/src/components/run-console.tsx`, `apps/web/src/components/node-output-panel.tsx`, `apps/web/src/components/stage-settings.tsx`, `apps/web/src/app/board.css`, `apps/web/src/app/inspector.css`, `apps/web/src/app/settings.css` (new), and matching component tests

### Work items
1. **De-clutter `NodeCard`:** Hide default/negative boilerplate (`"default model"`, `"no reviewer assigned"`, `"no run"`), remove the empty `.node-card-topline` row, move Delete out of the top-right corner into an overflow menu or inspector footer, reveal `.drag-handle` on `:hover`/`:focus-within`, move `useDraggable` `listeners` onto `.drag-handle` (fixing vertical touch scroll), format `run.status` into human labels, add left-border accents for `active` (`--primary`) and `failed` (`--error`), show WIP limits (`3 / 5`) in board column headers, and show an inline toast when a drag is blocked on a never-run card.
2. **Promote `RunConsole` out of the bottom stack:** Make `Run` a first-class tab in `NodeWorkspace` (or right-hand split pane on viewports >=1200px) with a live status dot. Add smart tail-follow (pause auto-scroll when scrolled >40px up + "Jump to latest" pill), `<details>` expandable tool arguments/results, timestamps, and an attempt selector for prior runs.
3. **Polish `NodeWorkspace` & `NodeOutputPanel`:** Switch tabs to proper ARIA `role="tablist"` / `role="tab"` / `role="tabpanel"` with badge counts (`Thread (2)`, `Artifacts (4)`, `Dependencies (1)`), track dirty state on `Overview` (disable `Save changes` when clean, warn before discarding edits on close), and add a "Show full answer" toggle in `NodeOutputPanel` instead of hard-clipping at 2,000 characters.
4. **Group `StageSettingsForm`:** Split the 20-field vertical wall into 4 clear sections (Basics & Guide, Flow & Transitions with stage multi-select chips replacing comma-separated slugs, Policies & Access, Execution & Danger Zone) and extract Settings CSS from `board.css` into `settings.css`.

### Output expectations
- Idle card height drops ~30% with zero boilerplate text.
- No nested scrollbars inside `NodeWorkspace`; scrolling up in `RunConsole` stays pinned where the user is reading.

### Validation
- Updated unit tests (`board-view.test.tsx`, `node-workspace.test.tsx`, `run-console.test.tsx`, `stage-settings.test.tsx`).
- Visual verification at 1440px and 1024px across idle, running, waiting, and failed states.
- `pnpm check`, `pnpm e2e`, and `pnpm walk:ux` pass.

### Reasonable expectations
- Preserve existing `data-testid` hooks used by Playwright specs where possible, updating specs intentionally where interaction structure improves.

---

## Track 2E: Frictionless human-in-the-loop automation

- **Branch / Worktree:** `feat/v2-2e-scoped-approvals` / `../wg-wt-2e`
- **Owned files:** `packages/contracts/src/interaction.ts`, `packages/contracts/src/column.ts`, `apps/engine/src/db/schema.ts` + additive migration, `apps/engine/src/providers/claude/provider.ts`, `apps/engine/src/runtime/supervisor.ts`, `apps/engine/src/http/routes/interactions.ts` (or `run-commands.ts`), `apps/web/src/components/interaction-panel.tsx`, `apps/web/src/components/attention-inbox.tsx`, `apps/web/src/components/human-action-notice.tsx`

### Work items
1. **Scoped approval memory:** Extend approval answers with optional scope (`once` | `this_run` | `board_prefix`). Persist board-level prefix rules (e.g., `pnpm test`) in an audited SQLite table (never allowing secrets or wildcard `*` bypasses) and auto-approve matching asks with an explicit `interaction.auto_approved` audit event.
2. **Conditional auto-advance:** Evaluate `approval_policy: "conditional"` in `supervisor.ts` against the stage's `required_checks` and `required_artifacts` so runs that satisfy all checks advance automatically, while failing or incomplete runs still park as `advance_pending`.
3. **Batch Attention triage:** Add an "Approve ready advances" / "Dismiss stale" batch action in `AttentionInbox` for `advance_pending` cards that already have passing checks.
4. **One-click `HUMAN_REQUIRED` resume:** Add a `"Done, resume task"` button on `HumanActionNotice` that immediately queues a continuation run with a note that the operator completed the external step.

### Output expectations
- Repeated safe commands (`pnpm test`, `git status`) require one approval per run or board instead of per call, with every auto-approval recorded in the event log.
- Conditional stages advance without manual dragging when required checks pass.

### Validation
- Engine tests proving: `this_run` scope does not leak to another run; `board_prefix` rejects overly broad/wildcard patterns; `conditional` parks when a check fails and advances when all checks pass.
- Web + E2E tests for scoped approval buttons and one-click `HUMAN_REQUIRED` resume.
- `pnpm check` and `pnpm e2e` pass.

### Reasonable expectations
- Scoped approval rules are strictly opt-in per operator click and editable/revocable in Board Settings; never auto-grant destructive commands (`rm -rf`, `git push --force`, etc.).

---

## Phase 2 Checkpoint Gate

Before starting Phase 3, merge `2A -> 2B -> 2D -> 2E -> 2C` into `feat/v2-hardening-ux-automation` and run:
1. `pnpm check`
2. `pnpm test --coverage`
3. `pnpm mutate:core`
4. `pnpm check:desktop`
5. `pnpm e2e`
6. `pnpm walk:ux`
7. Update `STATUS.md` with new verified gate counts.
