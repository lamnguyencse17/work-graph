# Work Graph

A graph-native work system with a Kanban projection.

Status: phases 1–9 are implemented and verified in this checkout on `main` — typed contracts, the graph and workflow packages, migration-first SQLite persistence, the authenticated Fastify engine with SSE, the run supervisor with the Hermes and Claude Code adapters, the Next.js board, graph and inspector, and the Tauri shell that packages them. Gates: `pnpm check` 114 files / 2,201 tests, `pnpm e2e` 12 specs, `pnpm walk:ux` 71 pass and 2 `live`, `pnpm perf`, and live provider gates on both CLIs. Signing the bundle is out of scope by operator ruling. Future code changes require explicit authorization.

Repository: https://github.com/lamnguyencse17/work-graph

## Product concept

The canonical model is a typed work graph. Nodes represent tasks, milestones, decisions, reviews, and artifacts. Edges represent blocking dependencies, decomposition, review gates, artifact flow, and informational relationships.

Each node also has a workflow state. Custom columns define those states, their guides, and their transition policies. The Kanban board groups nodes by state; the graph canvas shows the same nodes and their relationships.

The system is built for one local user. Hermes is the first-class execution adapter. Claude Code is the second adapter. Both stream normalized live events into the same card and run timeline.

## Settled direction

- Single-user only. No teams, organizations, roles, invitations, seats, or presence.
- Local-first. SQLite plus filesystem workspaces.
- The work graph is canonical. Kanban is a projection.
- Custom columns are executable workflow contracts, not cosmetic buckets.
- AI proposes transitions. The graph and workflow engine validates them.
- Worker and orchestrator are first-class roles with different permissions and responsibilities.
- Every node can select Hermes or Claude Code and configure its model.
- A reviewer is separate from the orchestrator and has independent platform/model configuration.
- Live activity, messages, tool calls, errors, reviewer decisions, and completion stream in real time.
- Maximum visibility is a product requirement across cards, graph nodes, inspector, and run console.
- Every unsuccessful run exposes retry choices or a clear non-retriable reason.
- UI and backend performance are release gates; UX is the primary success criterion.
- No Hermes board import/export or two-way board synchronization.
- No changes to Hermes itself.

## Document map

- `VISION.md` - product purpose, scope, principles, and success criteria.
- `SECURITY.md` - local threat model, trust boundaries, and hard AI rules.
- `AI_GUARDRAILS.md` - execution discipline for future implementation agents.
- `MASTER_PLAN.md` - architecture, directory plan, APIs, data model, prompts, and phases.
- `PROGRESS.md` - verified phase tracker; phases 1–9 are closed.
- `AGENTS.md` - short entry point for future coding agents.
- `CONTEXT.md` - canonical product glossary.
- `docs/product-requirements.md` - settled requirements and acceptance criteria.
- `docs/domain-model.md` - graph nodes, edges, runs, interactions, and invariants.
- `docs/workflow-contract.md` - column policy, transition proposals, and validation.
- `docs/worker-orchestrator.md` - worker/orchestrator roles, tools, and lifecycle.
- `docs/architecture.md` - process boundaries, storage, streaming, retry, and recovery.
- `docs/event-contract.md` - normalized live event vocabulary and replay rules.
- `docs/api-contract.md` - implemented HTTP routes and payloads.
- `docs/adapters/hermes.md` - first-class Hermes adapter contract.
- `docs/adapters/claude.md` - Claude Code stream-json adapter contract.
- `docs/tech-stack.md` - proposed stack and rationale.
- `docs/design-system.md` - application of `taste.md` to product UI.
- `docs/testing-strategy.md` - unit, integration, E2E, performance, and provider verification.
- `docs/roadmap.md` - accepted build order, with import/export removed.
- `docs/backlog.md` - closed work items, each naming the code that closed it.
- `docs/open-questions.md` - decisions that remain open for later phases.

## Roadmap

1. Graph and workflow core with SQLite.
2. Custom columns and policy compiler.
3. Board view and graph view over the same nodes.
4. SSE event stream.
5. Hermes adapter with live streaming.
6. Card inspector and run console.
7. Questions, approvals, and same-session resume.
8. Claude Code stream-json adapter.
9. Optional Tauri shell.

## Working on Windows

The repository is developed on macOS and runs on Windows. The gate scripts are
Node programs, and CI runs lint, format, typecheck, invariants and the test suite
on a `windows-latest` runner alongside the Ubuntu and macOS jobs.

1. Node 22.22 or newer (`.node-version`) and the pnpm version `packageManager` names:
   `npm install -g pnpm@8.10.2`, or `corepack enable pnpm`.
2. `pnpm install`. No Visual Studio build tools are needed: better-sqlite3 ships a
   win32 prebuild, and `pnpm.neverBuiltDependencies` in the root manifest stops pnpm
   from attempting the node-gyp rebuild that a machine with only Python 3.13 cannot
   complete.
3. `pnpm check` (lint, format, typecheck, invariants, tests) and `pnpm e2e` take the
   same form as on macOS.

What differs, and why:

- The checkout is LF. `.gitattributes` says so, which is what keeps prettier's `lf`
  default from failing `pnpm format:check` on every file of a CRLF working tree.
- Provider CLIs are resolved through `PATH`/`PATHEXT` and spawned through `cmd.exe`
  when they are `.cmd` shims, which is how npm installs them. A native `.exe`
  (Hermes' installer, Claude Code's native installer) is spawned directly.
- A killed run ends its whole process tree with `taskkill /T`: Windows has no
  process group to signal, and the process the engine holds may be the shell rather
  than the CLI.
- `pnpm check:desktop` runs the Tauri shell's Rust gate and needs a Rust toolchain.
  Bundling needs the Tauri CLI (`cargo install tauri-cli --version "^2"`, or
  `pnpm dlx @tauri-apps/cli build`); `pnpm verify:app` builds and launches the
  release binary and probes it the same way it does on macOS.
- The desktop shell keeps its data in the platform's app-data directory
  (`%APPDATA%\dev.workgraph.desktop\engine` on Windows); without the shell, the
  engine writes to `WORK_GRAPH_DATA_ROOT`.

## Current state

The repository is a pnpm TypeScript monorepo: strict contracts, deterministic graph and workflow packages, migration-first SQLite persistence, an authenticated Fastify engine that owns runs over SSE, and a Next.js board, graph and inspector. Hermes and Claude Code are adapters behind one provider contract; the Tauri shell starts the engine, loads the local UI, and stops it on close. Credentials live in the environment or in the provider's own login and never in SQLite, and no runtime database is committed.
