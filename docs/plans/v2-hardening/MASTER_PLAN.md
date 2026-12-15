# Work Graph v2 hardening, UX craft, and automation master plan

- **Integration branch:** `feat/v2-hardening-ux-automation` (branched from `main`)
- **Plan directory:** `docs/plans/v2-hardening/`
- **Goal:** Make it structurally hard for AI agents to introduce mistakes in Work Graph, fix active runtime and UX defects, cut token burn, reduce manual operator work, and prepare the codebase for additional providers and work types.
- **Ordering:** Strictly highest impact first (Phase 1 -> Phase 2 -> Phase 3), with parallel git worktree tracks inside each phase.

---

## Pre-flight requirement (before creating worktrees)

`git worktree add` checks out the committed `HEAD` of `feat/v2-hardening-ux-automation`, not uncommitted working-tree files.

Before launching Phase 1 worktrees, inspect `git status --short` on `feat/v2-hardening-ux-automation`. At branch creation time, the working tree contains uncommitted work-in-progress changes (including `human-action`, `lane-access`, `skills`, and `browser` routes). Decide with the operator (or checkpoint via a clean WIP commit on `feat/v2-hardening-ux-automation` after confirming `pnpm check` passes) so every worktree branches from a clean, known-good commit. Never run `git checkout --` or `git reset --hard` on pre-existing uncommitted work.

---

## Program structure and impact order

|    Phase    | Detailed plan                                                           | Focus                                                                                                                                                                                                                                                                                                                                                          | Parallel tracks  | Target duration |
| :---------: | :---------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------: | :-------------: |
| **Phase 1** | `docs/plans/v2-hardening/phase-1-foundation-and-critical-bugs.md`       | Immediate high-ROI fixes: cut 60K-token session bloat, close `pnpm check` blind spots, fix 8 active runtime bugs + shutdown leaks, fix default auto-flow + delta `--resume` briefs, fix broken CSS tokens + collapsed Attention badge.                                                                                                                         | 5 (`1A` to `1E`) |     1 week      |
| **Phase 2** | `docs/plans/v2-hardening/phase-2-contracts-guardrails-and-core-ux.md`   | Structural guardrails & core UX: shared HTTP Zod DTOs, branded IDs, generated SQL checks, type-aware ESLint + boundaries + CI/hooks, Rust & `api.ts` tests + `fast-check` + coverage/mutation gates, `NodeCard` + `RunConsole` + `StageSettings` overhaul, scoped approval memory & conditional auto-advance.                                                  | 5 (`2A` to `2E`) |     2 weeks     |
| **Phase 3** | `docs/plans/v2-hardening/phase-3-architecture-dst-and-extensibility.md` | Deep reliability & extensibility: split `supervisor.ts` / `http/server.ts`, retire `Column` vs `Stage` dual model, SQLite immutability triggers + DST + `/health` watchdog, differential provider conformance + pluggable `ProviderRegistry` + templates, `⌘K` workbench + Graph edge controls + Tauri polish, agent evals + Git worktrees + SDK host channel. | 5 (`3A` to `3E`) |  2 to 3 weeks   |

---

## Parallel git worktree orchestration

All worktrees branch off `feat/v2-hardening-ux-automation` and merge back into `feat/v2-hardening-ux-automation` via `--no-ff` (or fast-forward after rebase) once their track validation passes.

### Worktree layout convention

Keep worktrees outside the main repo directory to avoid Vite/Next/Vitest watching sibling trees:

```bash
# Example: create a worktree for Track 1A
git worktree add ../wg-wt-1a -b feat/v2-1a-docs-tokens feat/v2-hardening-ux-automation
cd ../wg-wt-1a && pnpm install --frozen-lockfile --prefer-offline

# After Track 1A passes its validation gate, merge into integration branch:
cd /Users/someone/repos/work-graph
git checkout feat/v2-hardening-ux-automation
git merge --no-ff feat/v2-1a-docs-tokens -m "phase-1a: split PROGRESS.md and reconcile agent docs"
pnpm check

# Clean up finished worktree and branch:
git worktree remove ../wg-wt-1a
git branch -d feat/v2-1a-docs-tokens
```

### Dependency DAG and merge waves

```text
Phase 1 (Wave 1):
  Parallel group 1: [1A Docs]  [1B Static Gates]  [1C Runtime Bugs]  [1E UI CSS/Attention]
  Sequential tail:  [1D Auto-Flow & Delta Briefs]  (starts on packages/workflow in parallel; rebases on 1C before touching supervisor.ts/provider.ts)
  Merge order:      1B -> 1A -> 1E -> 1C -> 1D
  Checkpoint 1:     Full pnpm check + pnpm check:desktop + pnpm e2e + pnpm perf + pnpm walk:ux

Phase 2 (Wave 2, starts after Checkpoint 1):
  Parallel group 1: [2A Shared Contracts/IDs]  [2B ESLint/CI/Hooks]  [2D Core UX]
  Parallel group 2: [2C Test Depth] (rebases on 2A for api.ts Zod types)  [2E Scoped Approvals] (rebases on 2A for contract schemas)
  Merge order:      2A -> 2B -> 2D -> 2E -> 2C
  Checkpoint 2:     Full pnpm check + coverage + pnpm mutate:core + pnpm check:desktop + pnpm e2e + pnpm walk:ux

Phase 3 (Wave 3, starts after Checkpoint 2):
  Parallel group 1: [3A Split Supervisor/Retire Column]  [3D Workbench/Graph/Tauri UX]
  Parallel group 2: [3B SQL Constraints/DST/Watchdog] (after 3A splits supervisor.ts)
                    [3C ProviderRegistry/Templates]   (after 3A retires Column shims)
                    [3E Evals/Git Worktrees/SDK Host] (independent except SDK host touches claude provider)
  Merge order:      3A -> 3D -> 3B -> 3C -> 3E
  Checkpoint 3:     Full pnpm check + DST + differential conformance + pnpm check:desktop + pnpm e2e + pnpm perf + pnpm walk:ux + live gates (with operator approval)
```

### Worktree isolation rules

1. **Strict file ownership:** A track may only edit files listed in its ownership table. If a track discovers it needs a change outside its owned files, it must either wait for the owning track to merge or record a minimal interface stub and rebase after merge.
2. **Never share `.e2e-data` or ports across worktrees:** Each worktree running Playwright or engine integration tests must set distinct `WORK_GRAPH_DATA_ROOT`, `ENGINE_PORT`, and `WEB_PORT` (fixed in Track `1B`).
3. **Always run `pnpm check` on the integration branch after every merge** before starting the next dependent wave.
4. **Keep `AGENTS.md` non-negotiable rules intact:** No team features, no direct Hermes Kanban DB access, no raw provider HTML, no secrets in SQLite, no worker self-approval, no agent-authored workflow policy changes.

---

## Global output expectations, validation, and reasonable expectations

### Output expectations (every track)

- Clean, focused commits scoped to the track's owned files.
- Regression tests written _before_ or alongside every bug fix, proven to fail on the unfixed code (or by planted violation for static gates).
- Zero new `any`, `@ts-ignore`, `@ts-expect-error` (except deliberate negative type tests), or `eslint-disable` comments.
- Updated `STATUS.md` (created in Track `1A`) at each phase checkpoint with measured gate counts and any unverified surfaces.

### Validation tiers

- **Track gate (required before merge):** Every validation command listed in the track's section passes with zero skipped or vacuous tests, plus `pnpm check`.
- **Phase checkpoint gate (required before starting next phase):** `pnpm check`, `pnpm check:desktop`, `pnpm e2e`, `pnpm perf`, and `pnpm walk:ux` all pass on `feat/v2-hardening-ux-automation`.
- **Live provider gates (`pnpm live:providers`, `pnpm live:dialog`):** Run only at Phase 1 and Phase 3 checkpoints (or when provider wire formats change) to conserve live API budget, and only when the operator authorizes live CLI execution.

### Reasonable expectations and explicit non-goals

- **No pushing to `origin` automatically:** All work stays local on `feat/v2-hardening-ux-automation` until the operator authorizes a push or merge to `main`.
- **No unsigned-bundle notarization or Apple signing:** Desktop signing remains out of scope by prior operator ruling.
- **No dark mode in this program:** Light editorial palette is preserved; Track `1E` replaces hardcoded hex colors with semantic tokens so dark mode is unblocked later, without doubling QA surface now.
- **No team/multi-user/cloud sync features:** Single-user, local-first remains non-negotiable.
- **Bounded scope on SDK host channel (`3E`):** If the upstream Claude CLI or Agent SDK protocol does not expose a stable bidirectional answer channel without undocumented hacks, Track `3E` delivers a measured spike report and keeps `question_prompts`/`plan_dialogs`/`elicitation` false rather than shipping brittle screen-scraping.
- **Stop-on-3-failures rule:** Any agent hitting 3 consecutive failed attempts on the same hypothesis halts, preserves logs, and reports the exact blocker instead of spiralling.

---

## Master progress tracker

|                Track                 | Branch                            |                       Status                        | Owner / Worktree |   Checkpoint verified    |
| :----------------------------------: | :-------------------------------- | :-------------------------------------------------: | :--------------- | :----------------------: |
|              Pre-flight              | `feat/v2-hardening-ux-automation` |                  Done (`237d570`)                   | Main checkout    |  Yes: 120 files / 2,264  |
|                 `1A`                 | `feat/v2-1a-docs-tokens`          |                 Merged (`9f1d35a`)                  | removed          |     Yes: 121 / 2,268     |
|                 `1B`                 | `feat/v2-1b-static-gates`         |                 Merged (`604957d`)                  | removed          |     Yes: 120 / 2,264     |
|                 `1C`                 | `feat/v2-1c-runtime-bugs`         |      Merged (`9d1e2a7`) + `401e9df`, `a3e126e`      | removed          |     Yes: 124 / 2,310     |
|                 `1D`                 | `feat/v2-1d-autoflow-briefs`      | Merged (`1a94fe5`, `62b2a21`, `982df2f`, `27eb8a6`) | removed          |     Yes: 123 / 2,307     |
|                 `1E`                 | `feat/v2-1e-css-attention`        |                 Merged (`204383b`)                  | removed          | Yes: 122 / 2,277, e2e 13 |
| **Open inside merged tracks:** none. |

| `2A` | `feat/v2-2a-shared-contracts` | Merged (`a44d108`, `93368c8`), closed on the branch by `51b10cd` (response + SSE validation) and `9488904` (branded ids) | removed | Yes: 128 / 2,334, e2e 13 |
| `2B` | `feat/v2-2b-eslint-ci-hooks` | Merged (`37a4d08`, `1a4af6e`, `c8b9427`) into `3458d55` | removed | Yes: 128 / 2,350, `pnpm knip` clean, invariants green |
| `2C` | `feat/v2-2c-test-depth` | Pending | `../wg-wt-2c` | No |
| `2D` | `feat/v2-2d-core-ux` | Merged `e1f66f2` | removed | Yes |
| `2E` | `feat/v2-2e-scoped-approvals` | Merged at `f6b655c` | removed | No |
| `3A` | `feat/v2-3a-arch-cleanup` | Merged at `d90b79f` (`31e1da5`, `d084e80`, `7499f1f`) | removed | Yes: 139 / 2,471 unchanged, e2e 15 |
| `3B` | `feat/v2-3b-dst-watchdog` | Merged at `dbeed22` (`11ae7b9`, `5ddb204`, `333f51f`, `e51bbe2`, `fe20879`) | removed | Yes: 144 / 2,533, DST 120 seeds 3.5s, desktop 15 cargo tests |
| `3C` | `feat/v2-3c-provider-diversity` | Merged at `c084b40` | removed | Yes: 143 / 2,606 after conflict resolution, e2e 15 |
| `3D` | `feat/v2-3d-workbench-ux` | Merged at `d7ee222` | removed | Yes: 140 / 2,507, e2e 30, walk 80/2 |
| `3E` | `feat/v2-3e-evals-worktrees-sdk` | Merged at `f47f76a` | removed | Yes: 144 / 2,648, eval dry-run 25/25 |

**Phase 1 is complete.** Every track and every follow-up inside it is merged.
Checkpoint 1 gates (`pnpm check`, `pnpm check:desktop`, `pnpm e2e`, `pnpm perf`,
`pnpm walk:ux`) run against `a3e126e`; results are recorded in `STATUS.md`.

**Post-merge hardening on this branch.** Found while auditing the merged Phase 1
tracks; each fix carries a regression test that was proven failing first.
`dfb34e3` — answer idempotency, late answers, `stop()` claim ordering, fenced
settlement moves in all three paths. `25ee691` — a closed ask channel no longer
ends the run's stdout, and the ask bound counts bytes. `832f574` — boot repairs
run only under the owner claim, the escalate hand-over is one transaction, and
the SSE teardown case asserts what it claims. `2485134` — the delta brief carries
approvals and new artifacts; the hand-off section ships only with browser access.
Gate at `2485134`: `pnpm check` 128 files / 2,350 tests.

Two items inside the merged `1D` track are still open, recorded here rather than
left as a silent gap: the bounded auto-retry defaults (`auto_retry`,
`prefer_checkpoint_resume`) need a decision on where the default lives — the
schema default applies to every board, the stage default to the shipped one — and
artifact relative paths plus one-line summaries need `GraphArtifact` to carry
them, which is a contract change in `2A` or `2C` territory.

One item arrives at `3B` before it can touch a schema constraint: the engine's
`migrations/meta/` holds drizzle-kit snapshots `0000`..`0006` only, while
migrations `0007` onward are hand-written, so `drizzle-kit generate` diffs
against the `0006` snapshot and cannot be trusted. Decide there whether to
resume snapshotting from the current head or delete the stale snapshots and take
a fresh baseline, and do it before changing any constraint.
