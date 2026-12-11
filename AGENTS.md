# Work Graph - Agent Entry Point

## What is Work Graph?

Work Graph is a planned single-user, local-first AI work system. The canonical model is a typed graph. Columns define workflow states and executable policy. The Kanban board and graph canvas are two views of the same nodes. Hermes is the first execution adapter; Claude Code is second.

## Current status

Phases 1–9 are implemented and verified on `main` in this checkout: typed contracts, the graph and workflow packages, migration-first SQLite, the Fastify engine with durable SSE, the run supervisor, the Hermes and Claude Code adapters, the Next.js board, graph and inspector, and the Tauri shell. Gates at the newest commit: `pnpm check` 114 files / 2,201 tests, `pnpm e2e` 12 specs, `pnpm perf`, `pnpm live:providers` on both CLIs, and `pnpm walk:ux` 71 pass with 2 `live`. Capability detail and history live in `PROGRESS.md` and `docs/adapters/conformance.md`.

Adapter capability: Hermes reports streaming and interrupt; Claude reports streaming, interrupt, exact resume and `permission_prompts` true on the per-run MCP prompt tool (`--permission-prompt-tool` with `--mcp-config`, `--strict-mcp-config`, `--permission-mode manual`), proven live in three modes by `apps/engine/scripts/live-dialog-gate.ts`. `question_prompts`, `plan_dialogs` and `elicitation` stay false: the host prompt tool raises an `AskUserQuestion` and cannot answer one (five token-proofed shapes, `docs/research/spike-question-shape.md`), and no round trip has been observed for the other two. An adapter argv that carries a secret is refused before a process starts, and a provider ask whose payload carries one is declined with a reason the model can act on instead of failing the run (`apps/engine/test/providers/claude-provider.test.ts`). Signing the desktop bundle is out of scope by operator ruling. The branch is local: `origin` carries `main` only.

## Read first

1. `PROGRESS.md` for current state.
2. `MASTER_PLAN.md` for architecture and phases.
3. The contract under `docs/` for the active work.
4. `SECURITY.md` and `AI_GUARDRAILS.md` before any execution work.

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

1. Read `PROGRESS.md`.
2. Read `docs/product-requirements.md`.
3. Check `git status --short` and branch.
4. Name the exact phase, target, and verification.
5. Read the owning contract and tests before editing.

## Session end

1. Run focused tests.
2. Run typecheck for TypeScript changes.
3. Re-read the changed artifact.
4. Update `PROGRESS.md` with verified evidence.
5. Report unverified surfaces.
6. Commit only when authorized.

## Current next step

Nothing is queued: every backlog item is closed, Phases 1–9 are done in the terms the plans set, and `PROGRESS.md` records the current counts (`pnpm walk:ux` 71 pass with 2 `live`, `pnpm check` 114 files / 2,201 tests). The permission dialog is measured at all three layers, and the question dialog is measured-negative rather than pending. The one open product decision is whether to build the SDK host channel that would make `question_prompts`, `plan_dialogs`, and `elicitation` real; until then those three stay false and an ask is declined on the wire. Workspace retention is the one open question in `docs/open-questions.md`. Pushing is a separate authorization; `origin` carries `main` alone.
