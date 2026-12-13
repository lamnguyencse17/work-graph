# Work Graph - Agent Entry Point

Single-user, local-first AI work system. The canonical model is a typed graph;
columns define workflow states and executable policy; the Kanban board and the
graph canvas are two views of the same nodes. Hermes is the first execution
adapter, Claude Code the second.

Live state, gate counts, and open decisions: `STATUS.md`.
Plan of record: `docs/plans/v2-hardening/MASTER_PLAN.md`.
History before this program: `docs/history/PROGRESS-ARCHIVE.md`.
Adapter capability, measured: `docs/adapters/conformance.md`.

## Non-negotiable rules

- No team or organization features.
- No direct Hermes Kanban database reads or writes.
- No Hermes board import/export.
- No provider screen-scraping as the long-term integration method.
- No polling where live streaming is required.
- No worker self-approval.
- No agent-authored workflow policy changes.
- No raw provider output rendered as trusted HTML.
- No secret storage in SQLite.
- No implementation before explicit authorization.

`SECURITY.md` is the security model behind these rules. `AI_GUARDRAILS.md`
holds the anti-loop, anti-spiral, and decision-priority rules that govern how
work proceeds. This file is the single source of truth for the session
checklists; no other document repeats them.

## Architecture decisions

| Decision           | Choice                                           |
| ------------------ | ------------------------------------------------ |
| Canonical model    | Typed work graph                                 |
| Kanban             | Projection grouped by node state                 |
| Custom columns     | Human guide plus structured policy               |
| Per-node execution | Hermes or Claude Code plus configurable model    |
| Reviewer           | Separate role with independent platform/model    |
| AI transitions     | Proposal validated by engine                     |
| Retry              | Always visible, bounded, and audited             |
| Visibility         | Maximum live visibility across all work surfaces |
| Performance        | UI and backend release gates                     |
| Persistence        | SQLite plus filesystem                           |
| Realtime           | SSE with durable replay                          |
| Runtime            | Next.js web plus Fastify engine                  |
| First adapter      | Hermes                                           |
| Second adapter     | Claude Code                                      |
| Team features      | None                                             |

## Session start

1. Read `STATUS.md`.
2. Read the active phase plan under `docs/plans/`.
3. Check `git status --short` and the branch.
4. Name the exact phase, target, and verification command.
5. Read the owning contract and tests before editing.

## Session end

1. Run the focused tests.
2. Run typecheck for TypeScript changes.
3. Re-read the changed artifact at its current revision.
4. Update `STATUS.md` with verified evidence only.
5. Report unverified surfaces.
6. Commit only when authorized.

## Verification commands

`pnpm check` runs lint, format, typecheck, and the full test suite; `pnpm
check:fast` is the tight loop while iterating. `pnpm check:desktop` gates the
Tauri shell (typecheck, rustfmt, clippy with `-D warnings`, `cargo test`). `pnpm
e2e`, `pnpm perf`, and `pnpm walk:ux` are the browser, performance, and
acceptance gates. `pnpm live:providers` and `pnpm live:dialog` spend real
provider turns and run only on explicit authorization.
