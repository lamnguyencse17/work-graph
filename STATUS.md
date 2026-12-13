# Work Graph - Status

Single-user, local-first AI work system. Typed graph is the model; the board and
the canvas are two views of it. Hermes is the first adapter, Claude Code second.

## Now

- Branch: `feat/v2-hardening-ux-automation` (local; `origin` carries `main`).
- Program: v2 hardening, UX craft, and automation. Plan of record:
  `docs/plans/v2-hardening/MASTER_PLAN.md`; track state in
  `docs/plans/v2-hardening/STATUS.md`.
- Phases 1-9 are built. This program hardens them; it adds no product surface
  that the security model has not already allowed.
- Phase 2 track 2A is merged, then extended on the branch with response and
  stream-frame validation (`51b10cd`); branded ids are the one item still open.
  2B, 2C, 2D and 2E are not started.
- Phase 1 is complete: 1A docs, 1B static gates, 1C runtime and lifecycle
  (including publish-after-commit and draining questions on close), 1D auto-flow
  and the brief work (compaction, resolved reviewer, delta resume brief), and 1E
  CSS and attention. Checkpoint 1 gates are running against `a3e126e`.

## Gates (verified)

| Gate | Result | When |
| --- | --- | --- |
| `pnpm check` | 127 files, 2,329 tests, exit 0 | response validation, this branch |
| `pnpm check:desktop` | cargo check, fmt, clippy `-D warnings`, 4 tests | checkpoint 1, `cfb732c` |
| `pnpm e2e` | 13 specs passed, 55.1s | checkpoint 1, `a3e126e` |
| `pnpm perf` | 4 cases passed (board render at 50/100/200 stages) | checkpoint 1, `a3e126e` |
| `pnpm walk:ux` | 71 pass, 2 `live`, 0 failed | checkpoint 1, `a3e126e` |
| `pnpm live:providers`, `pnpm live:dialog` | measured 2026-12-08 on Claude 2.1.339 | needs authorization to re-run: both cost provider turns |

`pnpm check` typechecks the web tests and e2e specs, formats and lints `.tsx`
and `.css`, and bounds vitest at half the cores so a loaded host does not fail
healthy process-spawning tests.

Brief size, measured on the compile-brief fixture: 5,573 bytes before the
compaction in 1D2, 4,318 after, and 696 for a resumed session's delta (83.9%
smaller than the full brief). A board with 500 unrelated decisions used to add
69,390 bytes to every brief; it now adds none.

Two environment notes for reproducing these. `pnpm e2e` and `pnpm walk:ux` must
run with `env -u PLAYWRIGHT_BROWSERS_PATH`: this shell pins the variable at
`~/.hermes/tools`, which holds no headless build, so Playwright cannot launch and
five criteria read as failed — with the variable unset the same tree reports 71
pass and 2 `live`. And `check:desktop` in a worktree needs the generated
`engine-resources` and `web-resources` from a built checkout.

## Open decisions

1. Whether to build the SDK host channel that would make `question_prompts`,
   `plan_dialogs`, and `elicitation` real. Until then all three stay false and a
   provider ask is declined on the wire with a reason the model can act on.
2. Workspace retention (`docs/open-questions.md`).
3. Pushing this branch and merging it into `main` — both are separate
   authorizations.

## History

`docs/history/PROGRESS-ARCHIVE.md` - everything written before this program,
unchanged and in order.
