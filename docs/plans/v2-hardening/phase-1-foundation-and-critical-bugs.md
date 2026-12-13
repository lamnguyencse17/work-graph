# Phase 1: Foundation, critical bugs, token savings, and gate repair

- **Parent plan:** `docs/plans/v2-hardening/MASTER_PLAN.md`
- **Why Phase 1 comes first:** These five tracks remove the largest immediate risks: a 60K-token session tax (`PROGRESS.md`), false-green lint/typecheck/format gates, 8 active runtime and security bugs, orphaned processes on desktop quit, broken default auto-flow, bloated `--resume` briefs, and broken CSS custom properties / hidden approvals.
- **Parallelism:** Tracks `1A`, `1B`, `1C`, and `1E` have zero overlapping files and run simultaneously in four git worktrees. Track `1D` can develop `packages/workflow/*` in parallel and rebase onto `1C` before wiring `supervisor.ts` and `provider.ts`.
- **Recommended merge order:** `1B -> 1A -> 1E -> 1C -> 1D`.

---

## Track 1A: Split `PROGRESS.md` and reconcile agent docs

- **Branch / Worktree:** `feat/v2-1a-docs-tokens` / `../wg-wt-1a`
- **Owned files:** `PROGRESS.md`, `STATUS.md` (new), `docs/history/PROGRESS-ARCHIVE.md` (new), `AGENTS.md`, `AI_GUARDRAILS.md`, `docs/adapters/conformance.md`, `MASTER_PLAN.md`, `VISION.md`, `.prettierignore`, `apps/engine/test/docs/conformance-parity.test.ts` (new)

### Work items
1. Move historical entries from `PROGRESS.md` (261 KB) into `docs/history/PROGRESS-ARCHIVE.md`.
2. Create a concise `<2 KB` `STATUS.md` at repo root with current gate counts, active branch, open decisions, and links to `docs/plans/v2-hardening/MASTER_PLAN.md` and `docs/history/PROGRESS-ARCHIVE.md`. Keep `PROGRESS.md` as a 10-line pointer to `STATUS.md` and the archive (or replace its session-start reference in `AGENTS.md`).
3. Add `docs/history/**` to `.prettierignore` and avoid huge padded markdown tables in `STATUS.md`.
4. Reconcile `docs/adapters/conformance.md`: align lines 60 and 93 with live-proven `CLAUDE_CAPABILITIES.permission_prompts = true`, and update `question_prompts` from `unmeasured` to `measured-negative` citing `docs/research/spike-question-shape.md`.
5. Remove obsolete Phase 1 rules (`S1`, `FM8`) from `AI_GUARDRAILS.md`, deduplicate the session-start/end checklist so `AGENTS.md` is the single source of truth, and add historical-reference headers to root `MASTER_PLAN.md` and `VISION.md` noting where the actual repo layout differs.
6. Add a doc-parity test (`apps/engine/test/docs/conformance-parity.test.ts`) that parses `docs/adapters/conformance.md` capability rows and asserts exact match with `CLAUDE_CAPABILITIES` and `HERMES_CAPABILITIES`.

### Output expectations
- `STATUS.md` is under 2,500 bytes.
- Zero contradictions between `AGENTS.md`, `docs/adapters/conformance.md`, and provider capability constants.

### Validation
- `wc -c STATUS.md` < 2500.
- `pnpm exec vitest run apps/engine/test/docs/conformance-parity.test.ts` passes, and temporarily flipping a capability flag in the test fails it by name.
- `pnpm check` passes.

### Reasonable expectations
- Do not delete historical records; archive them intact under `docs/history/PROGRESS-ARCHIVE.md`.
- Do not remove any non-negotiable security or product rule from `AGENTS.md` or `SECURITY.md`.

---

## Track 1B: Close `pnpm check` and feedback-loop blind spots

- **Branch / Worktree:** `feat/v2-1b-static-gates` / `../wg-wt-1b`
- **Owned files:** `package.json`, `eslint.config.mjs`, `tsconfig.base.json`, `.gitignore`, `apps/web/tsconfig.json`, `apps/web/tsconfig.test.json` (new), `apps/web/package.json`, `apps/engine/vitest.config.ts` (new), `apps/web/playwright.config.ts`, `apps/web/playwright.live.config.ts`, `apps/web/e2e/env.ts`, `scripts/verify-desktop.sh`

### Work items
1. Add `apps/web/tsconfig.test.json` (extending `apps/web/tsconfig.json`) covering `test/**/*.ts`, `test/**/*.tsx`, and `e2e/**/*.ts`, and wire it into `apps/web/package.json` `typecheck` so `pnpm typecheck` checks all 38 web tests and 10 E2E specs.
2. Update root `package.json` `format` and `format:check` globs to `"**/*.{ts,tsx,mjs,json,yaml,yml,css}"` and format existing `.tsx`/`.css` files in one clean formatting commit.
3. Update `eslint.config.mjs` custom rule block from `files: ["**/*.ts"]` to `files: ["**/*.{ts,tsx}"]`.
4. Add `apps/engine/vitest.config.ts` excluding `**/*.perf.test.*` so `pnpm --filter @work-graph/engine test` does not run perf benchmarks.
5. Enable `incremental: true` in `tsconfig.base.json` and ignore `*.tsbuildinfo` in `.gitignore`.
6. Isolate `playwright.live.config.ts` to its own scratch `WORK_GRAPH_DATA_ROOT` (separate from `.e2e-data`) and wrap `pnpm live:dialog` with `release-ports.mjs` and `restore-generated.mjs`.
7. Add `cargo clippy --all-targets -- -D warnings` and `cargo test` to `scripts/verify-desktop.sh`.
8. Add `pnpm check:fast` (`eslint` + `typecheck` + `vitest run --changed`) for sub-5-second agent iteration.

### Output expectations
- Every `.tsx`, `.css`, web test, E2E spec, and Rust clippy warning is covered by automated checks.
- Running `pnpm live:dialog` leaves zero dirty files in `git status`.

### Validation
- Plant one type error in `apps/web/test/`, one unformatted `.tsx` file, and one clippy warning in `apps/desktop/src-tauri/src/main.rs`; verify `pnpm check` and `pnpm check:desktop` reject all three, then revert the planted probes.
- Run `pnpm --filter @work-graph/engine test` and verify `board-query.perf.test.ts` is not executed.
- `pnpm check` and `pnpm check:desktop` pass cleanly.

### Reasonable expectations
- Fixing any pre-existing type errors uncovered in `apps/web/test/` or `apps/web/e2e/` is in scope for this track.
- Do not enable type-aware ESLint (`strictTypeChecked`) or `eslint-plugin-boundaries` yet; those belong to Track `2B` so `1B` lands quickly and unblocks Phase 1 merges.

---

## Track 1C: Fix the 8 active runtime bugs and shutdown/socket leaks

- **Branch / Worktree:** `feat/v2-1c-runtime-bugs` / `../wg-wt-1c`
- **Owned files:** `apps/engine/src/runtime/supervisor.ts`, `apps/engine/src/runtime/owner-lock.ts`, `apps/engine/src/db/client.ts`, `apps/engine/src/http/server.ts`, `apps/engine/src/http/run-commands.ts`, `apps/engine/src/http/sse.ts`, `apps/engine/src/providers/claude/provider.ts`, `apps/engine/src/providers/claude/prompt-channel.ts`, `apps/engine/src/questions/runner.ts`, `apps/engine/src/server.ts`, `apps/desktop/src-tauri/src/engine_lifecycle.rs`, and corresponding tests under `apps/engine/test/`

### Work items
1. **Atomic `applyClaimedCommand` (`supervisor.ts:1012-1048`):** Throw a typed rollback error when `resolveAnswer(applied)` returns `null` so `better-sqlite3` rolls back the `applied` status instead of committing an unresolved command.
2. **Post-commit SSE publishing (`db/client.ts`, `supervisor.ts:1509-1942`):** Add a `transactAndPublish()` helper that buffers events during SQLite transactions and publishes them to `eventBroker` only after commit succeeds. Refactor `settleReview`, `noteHumanAction`, `enterRunning`, `returnToOrigin`, and `advanceOnComplete` to use it.
3. **Fenced terminal write before lane move (`supervisor.ts:1632-1641`):** In `completeActive()`, perform `writeTerminal()` before (or atomically with) `returnToOrigin()` / `advanceOnComplete()` so a lost lease never moves a card.
4. **Safe shutdown & lockfile ownership (`supervisor.ts:323-356`, `owner-lock.ts:30-90`):** Release `engine.owner` only *after* `await Promise.allSettled(pending)` finishes. Write lockfile atomically (temp file + `rename` or `wx` + non-empty grace check) and check `holder.owner === this.owner` on release.
5. **Enforce CSRF Origin validation even when `LOCAL_TOKEN` is unset (`http/server.ts:216-252`):** Always run `validateOrigin()` on mutating requests (`POST`, `PATCH`, `PUT`, `DELETE`) regardless of whether `localToken` is configured.
6. **Fix HTTP idempotent answer replay & late answers (`http/run-commands.ts:134-193`):** Route idempotency checks through `durableCommands.submit()` before rejecting duplicate `answer` commands, and permit late answers for `expired` interactions over HTTP so `settleLateAnswers()` is reachable.
7. **Full lease checks (`supervisor.ts:1348,1395,1451`):** Verify `lease_expires_at > now` and `SETTLEABLE_RUN_STATUSES` in `answerRefusal`, `resolveAnswer`, and `recordInteractionRequest`.
8. **Atomic escalation route (`http/server.ts:598-621`):** Wrap comment creation, run start, and `questions.handedTo()` so a `409` leaves no orphaned comment.
9. **Resource, socket & shutdown leak fixes:**
   - `claude/provider.ts:531-545`: close `channel` in `try/finally` when argv credential check throws.
   - `claude/prompt-channel.ts:195-237,318`: cap inbound socket buffer at `ASK_LINE_LIMIT_BYTES`; when the ask channel closes, stop only the ask side and let `child.stdout` keep streaming.
   - `http/sse.ts:128`: attach `socket.on("error", cleanup)`.
   - `questions/runner.ts` + `server.ts:290-435`: track active question promises/AbortControllers, drain them in `onClose` before closing SQLite, and call `questions.abandonOpen()` only after `supervisor.start()` holds `engine.owner`.
   - `apps/desktop/src-tauri/src/engine_lifecycle.rs:516-521`: send `SIGTERM` with a 5-second grace wait before falling back to `SIGKILL` on Unix.

### Output expectations
- All 8 runtime bugs and 5 lifecycle leaks fixed with dedicated regression tests.
- Zero phantom SSE events on rollback; zero orphan child processes on desktop quit.

### Validation
- One failing regression test written per bug/leak, verified red before fix and green after.
- `pnpm check` and `pnpm check:desktop` pass.

### Reasonable expectations
- Keep `supervisor.ts` structure intact in this track (do not combine bug fixes with the Track `3A` decomposition refactor).

---

## Track 1D: Default board auto-flow and token-efficient delta briefs

- **Branch / Worktree:** `feat/v2-1d-autoflow-briefs` / `../wg-wt-1d`
- **Owned files:** `packages/workflow/src/default-columns.ts`, `packages/workflow/src/compile-brief.ts`, `packages/workflow/test/*`, `apps/engine/src/providers/shared/brief.ts`, `apps/engine/src/providers/hermes/provider.ts` (resume prompt selection), `apps/engine/src/providers/claude/provider.ts` (resume prompt selection, after `1C` merge), `apps/engine/src/runtime/supervisor.ts` (`onSettled` callback, after `1C` merge), `apps/engine/src/http/server.ts` (wiring `onSettled -> dispatchSettled`, after `1C` merge)

### Work items
1. **Fix default Triage transitions (`default-columns.ts:59`):** Change Triage `allowedTo` from `["todo", "blocked", "archived"]` to `["ready", "archived"]` so it matches `DEFAULT_BOARD_STATES`.
2. **Enable sensible default auto-flow (`default-columns.ts`):** Set default `advanceOnComplete` (`triage -> ready`, `running -> review`), enable bounded `auto_retry: true` (max 2 attempts for retryable transport/rate-limit errors) with `prefer_checkpoint_resume: true`.
3. **Wire `RunSupervisor` `onSettled` -> `dispatchSettled` (`supervisor.ts`, `http/server.ts`):** When `advanceOnComplete` transitions a card into `ready` or `done`, invoke `onSettled(nodeId)` post-commit so the card or newly unblocked `blocks` dependents auto-dispatch without manual clicks.
4. **Pass resolved reviewer into worker briefs (`providers/shared/brief.ts:92`):** Replace hardcoded `reviewer: null` with actual resolved reviewer metadata and eliminate the duplicate `graph.getBoard()` read on line 103.
5. **Compact initial brief (`compile-brief.ts`):**
   - Scope `## Prior decisions` (`compile-brief.ts:346`) to interactions on `node.id` and its direct neighbors instead of the whole board.
   - Deduplicate policy prose vs pretty-printed JSON (emit one compact structured block), drop disabled `retry_actions`, omit `## Human hand-offs` when `browser_access` is false, and include artifact relative paths + 1-line summaries.
6. **Delta `--resume` brief (`compile-brief.ts`, `shared/brief.ts`, `claude/provider.ts`, `hermes/provider.ts`):** When `run.provider_session_id !== null`, send a compact delta prompt containing only new operator requests, late interaction answers, or newly added artifacts instead of re-sending the 20-section initial brief.

### Output expectations
- A default board moves a task through `triage -> ready -> running -> review` and dispatches unblocked downstream tasks automatically when `done`.
- Initial brief size drops by at least 40%; `--resume` brief size drops by at least 80%; brief size stays constant as unrelated board interactions grow from 0 to 500.

### Validation
- Unit tests in `packages/workflow/test/compile-brief.test.ts` measuring initial brief byte reduction, `--resume` delta byte reduction, and O(1) interaction scaling.
- Engine integration test creating a default board with `A blocks B` and asserting end-to-end auto-advance and downstream auto-dispatch.
- `pnpm check` passes.

### Reasonable expectations
- Preserve every security prohibition and approval boundary in the compact initial brief; cut repetition and irrelevant sections, never safety rules.

---

## Track 1E: Fix CSS tokens, WCAG AA contrast, and collapsed-rail Attention badge

- **Branch / Worktree:** `feat/v2-1e-css-attention` / `../wg-wt-1e`
- **Owned files:** `apps/web/src/app/globals.css`, `apps/web/src/app/inspector.css`, `apps/web/src/app/board.css`, `apps/web/src/app/graph-view.css`, `apps/web/src/app/attention.css`, `apps/web/src/app/layout.tsx`, `apps/web/src/components/work-graph-app.tsx`, `apps/web/src/components/attention-inbox.tsx`, `apps/web/package.json` (`stylelint` devDep), `.stylelintrc.json` (new)

### Work items
1. Define `--font-mono`, `--ink-muted` (mapped to `--slate`), and semantic tint/ink tokens (`--danger-ink`, `--danger-bg`, `--warning-ink`, `--warning-bg`) in `globals.css:root`, replacing scattered hardcoded hex tints and fixing `.interaction-details-body` monospace rendering.
2. Darken `--steel` from `#787671` to `#6c6a64` (~5.0:1 contrast on `--surface` and `--surface-soft`) and replace raw `var(--warning)` text in `graph-view.css:68` with `var(--warning-ink)`.
3. Fix `prefers-reduced-motion` (`globals.css:67-76`) so loading/refresh indicators display a clear static state instead of silently freezing mid-spin.
4. Load `Inter` and `JetBrains Mono` via `next/font/google` in `layout.tsx` (or intentionally drop `Inter` to use native macOS system fonts cleanly without missing-font fallback).
5. Add a compact Attention bell icon + unread count badge visible whenever the sidebar is collapsed (`.rail-collapsed`) or viewport is `<= 760px`, so waiting approvals and failures are never hidden.
6. Add `stylelint` with `stylelint-value-no-unknown-custom-properties` and wire it into `pnpm lint` (or `apps/web` lint).

### Output expectations
- Zero undefined CSS custom properties across all stylesheets.
- WCAG AA (>=4.5:1) contrast on all text tokens.
- Waiting approvals remain visible when sidebar is collapsed or on narrow windows.

### Validation
- `stylelint "apps/web/src/app/*.css"` passes with 0 errors.
- Component + E2E test collapsing the sidebar and asserting the Attention badge shows the waiting count and opens/focuses the inbox on click.
- `pnpm check` and `pnpm e2e` pass.

### Reasonable expectations
- Keep the existing editorial warm-neutral + `#5645d4` visual identity intact; do not redesign layouts or add dark mode here.

---

## Phase 1 Checkpoint Gate

Before starting Phase 2, merge `1B -> 1A -> 1E -> 1C -> 1D` into `feat/v2-hardening-ux-automation` and run:
1. `pnpm check`
2. `pnpm check:desktop`
3. `pnpm e2e`
4. `pnpm perf`
5. `pnpm walk:ux`
6. Update `STATUS.md` with new verified gate counts.
