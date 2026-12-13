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

## Gates (verified)

| Gate | Result | When |
| --- | --- | --- |
| `pnpm check` | 120 files, 2,264 tests, exit 0 | this program, track 1B merge |
| `pnpm check:desktop` | `cargo clippy -D warnings`, `cargo test` 2 cases | track 1B, in the worktree |
| `pnpm e2e`, `pnpm perf`, `pnpm walk:ux` | 12 specs / green / 71 pass with 2 `live` | recorded before this program; not re-run since |
| `pnpm live:providers`, `pnpm live:dialog` | measured 2026-12-08 on Claude 2.1.339 | needs authorization to re-run: both cost provider turns |

`pnpm check` typechecks the web tests and e2e specs, formats and lints `.tsx`
and `.css`, and bounds vitest at half the cores so a loaded host does not fail
healthy process-spawning tests.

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
