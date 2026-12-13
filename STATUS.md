# Work Graph - Status

Single-user, local-first AI work system. The typed graph is the model; the board
and the canvas are two views of it.

## Now

- Branch: `feat/v2-hardening-ux-automation` (local; `origin` carries `main`).
- Program: v2 hardening, UX craft, automation. Plan of record:
  `docs/plans/v2-hardening/MASTER_PLAN.md`.
- Phases 1-9 are built; this program hardens them and adds no product surface the
  security model has not already allowed.
- Phase 2 track 2A is merged and now closed on the branch: request/response
  schemas, stream-frame validation (`51b10cd`) and branded ids (`9488904`).
  2B is merged (`3458d55`): type-aware lint and the guardrail plugins, the
  `pnpm invariants` script, `knip`, CI jobs and the hooks. 2C, 2D and 2E are not
  started.
- Phase 1 is complete: 1A docs, 1B static gates, 1C runtime and lifecycle, 1D
  auto-flow and briefs, 1E CSS and attention. Checkpoint 1 gates ran against
  `a3e126e`.

## Gates (verified)

| Gate                            | Result                                             | When                                      |
| ------------------------------- | -------------------------------------------------- | ----------------------------------------- |
| `pnpm check`                    | 128 files, 2,350 tests, exit 0                     | 2B merge, `3458d55`                       |
| `pnpm knip`, `pnpm invariants`  | clean                                              | 2B merge, `3458d55`                       |
| `pnpm check:desktop`            | cargo check, fmt, clippy `-D warnings`, 4 tests    | checkpoint 1, `cfb732c`                   |
| `pnpm e2e`                      | 13 specs passed, 55.1s                             | checkpoint 1, `a3e126e`                   |
| `pnpm perf`                     | 4 cases passed (board render at 50/100/200 stages) | checkpoint 1, `a3e126e`                   |
| `pnpm walk:ux`                  | 71 pass, 2 `live`, 0 failed                        | checkpoint 1, `a3e126e`                   |
| `live:providers`, `live:dialog` | measured 2026-12-08, Claude 2.1.339                | needs authorization: costs provider turns |

Brief size on the compile-brief fixture: 5,573 bytes before 1D2, 4,318 after,
3,615 with no browser access, 696 for a resumed session's delta. A board with 500
unrelated decisions used to add 69,390 bytes to every brief; now none.

`pnpm e2e` and `pnpm walk:ux` need `env -u PLAYWRIGHT_BROWSERS_PATH` on a machine
that pins it to a directory without a headless build.

## Open decisions

1. Build the SDK host channel that would make `question_prompts`, `plan_dialogs`
   and `elicitation` real. Until then all three stay false and an ask is declined
   on the wire with a reason the model can act on.
2. Workspace retention (`docs/open-questions.md`).
3. Pushing this branch, and merging it into `main`.

## History

`docs/history/PROGRESS-ARCHIVE.md` - everything written before this program.
