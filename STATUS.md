# Work Graph - Status

Single-user, local-first AI work system. The typed graph is the model; the board
and the canvas are two views of it.

## Now

- Branch: `feat/v2-hardening-ux-automation` (local; `origin` carries `main`).
- Program: v2 hardening, UX craft, automation. Plan of record:
  `docs/plans/v2-hardening/MASTER_PLAN.md`.
- Phases 1-9 are built; this program hardens them and adds no product surface the
  security model has not already allowed.
- Phase 2: 2A merged and closed (request/response schemas, stream-frame
  validation `51b10cd`, branded ids `9488904`); 2B merged (`3458d55`, type-aware
  lint, guardrail plugins, `pnpm invariants`, `knip`, hooks); 2C merged (`1d6b6b3`,
  test depth, coverage and mutation gates), 2D (`e1f66f2`, graph and inspector
  craft) and 2E (`f6b655c`, scoped approvals, conditional advance, attention
  batch, browser proof) all merged and closed.
- Phase 3 in progress: 3A merged at `d90b79f` (supervisor split 2,676 -> 688,
  `http/server.ts` 918 -> 475, zero `as unknown as`, Column/Stage dual model
  retired; 139 files / 2,471 tests unchanged, e2e 15) and 3D merged at `d7ee222`
  (command palette, URL state, keyboard fixes, graph controls, Tauri overlay
  title bar; 140 files / 2,507 tests, e2e 30, walk 80 pass with 2 `live`).
  3B, 3C and 3E are running. Two 3A findings are open by decision, not by
  oversight: seven pre-existing engine files still exceed the plan's 700-line
  cap (`normalize.ts` 1,085, `workflow/repository.ts` 1,047,
  `graph/repository.ts` 1,012, `db/schema.ts` 900, `runs/repository.ts` 895,
  `queue.ts` 880, `providers/claude/provider.ts` 782), and `Column` survives as
  the shape `@work-graph/workflow` evaluates policy over, because deleting the
  type means changing `packages/workflow`, outside 3A's ownership.
- Phase 1 is complete: 1A docs, 1B static gates, 1C runtime and lifecycle, 1D
  auto-flow and briefs, 1E CSS and attention. Checkpoint 1 gates ran against
  `a3e126e`.

## Gates (verified)

| Gate                            | Result                                             | When                                      |
| ------------------------------- | -------------------------------------------------- | ----------------------------------------- |
| `pnpm check`                    | 140 files, 2,507 tests, exit 0                     | 3D merge, `d7ee222`                       |
| `pnpm test:coverage`            | 91.94 / 86.1 / 96.22 / 94.16, floors 91/85/96/93   | checkpoint 2, `f6b655c`                   |
| `pnpm mutate:core`              | 78.73 (1719 killed, 358 survived, 116 no-cov)      | checkpoint 2, `f6b655c`                   |
| `pnpm knip`, `pnpm invariants`  | clean                                              | 2B merge, `3458d55`                       |
| `pnpm check:desktop`            | cargo check, fmt, clippy `-D warnings`, 12 tests   | checkpoint 2, `f6b655c`                   |
| `pnpm e2e`                      | 15 specs passed, 2.0m                              | checkpoint 2, `fee1636`                   |
| `pnpm perf`                     | 4 cases passed (board render at 50/100/200 stages) | checkpoint 2, `f6b655c`                   |
| `pnpm walk:ux`                  | 71 pass, 2 `live`, 0 failed                        | checkpoint 2, `f6b655c`                   |
| `live:providers`, `live:dialog` | measured 2026-12-08, Claude 2.1.339                | needs authorization: costs provider turns |

The mutation floor is a ratchet at 78 - the measurement rounded down - so it can only
rise. It measured 78.73 at checkpoint 2 on `f6b655c`, below the 78.87 recorded at
`1d6b6b3`; the floor does not follow it down, and the new surface's survivors are the
next mutation pass's work. 85 is the bar to design against, not a blocker: part of the remainder is
equivalent by construction (`compareIdSequences` maps `undefined` to `""`; the
self-approval guard checks two shapes `runSchema` already refuses), and the
alternative was a suppression comment in security-relevant source.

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
