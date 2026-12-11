# Work Graph - Proposed Tech Stack

## Constraints

- Single local user.
- Local-first durable storage.
- Hermes first, Claude Code second.
- Realtime streaming for all run activity.
- Custom columns with executable policy.
- Per-node Hermes/Claude platform and model selection.
- Separate reviewer configuration.
- Maximum live visibility and retry controls.
- UI and backend performance budgets.
- UX as the primary success criterion.
- Graph and board views over one model.
- No team infrastructure.
- No direct Hermes database integration.

## Stack

| Layer           | Choice                      | Notes                                         |
| --------------- | --------------------------- | --------------------------------------------- |
| Language        | TypeScript                  | Shared contracts across web, engine, adapters |
| Package manager | pnpm                        | Workspace support and strict installs         |
| Web             | Next.js App Router          | UI and local BFF                              |
| UI runtime      | React 19                    | Composition and concurrent rendering          |
| Styling         | Tailwind CSS v4             | Token-driven product UI                       |
| Components      | shadcn/ui on Radix          | Owned source, customized to design tokens     |
| Icons           | Phosphor                    | One icon family                               |
| Motion          | motion/react                | State feedback only                           |
| Board DnD       | dnd-kit                     | Accessible drag and drop                      |
| Graph           | React Flow + ELK            | Typed graph and auto-layout                   |
| Server cache    | TanStack Query              | Snapshots and mutations                       |
| UI state        | Zustand                     | Selection, filters, viewport                  |
| Virtual lists   | TanStack Virtual            | Long run timelines                            |
| Engine          | Fastify on Node.js          | Long-lived local daemon                       |
| ORM             | Drizzle                     | SQLite schema and migrations                  |
| Database        | SQLite WAL                  | Durable local truth                           |
| Validation      | Zod                         | HTTP, provider, event, and transition schemas |
| Realtime        | SSE                         | Replayable browser event stream               |
| Process control | Node child_process or execa | Provider subprocess lifecycle                 |
| Logging         | Pino                        | Structured local logs                         |
| Unit tests      | Vitest                      | Graph, workflow, adapter parsers              |
| Component tests | Testing Library             | Critical UI behavior                          |
| E2E             | Playwright                  | Real browser flows                            |
| Typecheck       | tsc --noEmit                | Required for TypeScript changes               |
| Native shell    | Tauri, optional             | Final roadmap item only                       |

## Workspace layout

    apps/
      web/
      engine/
    packages/
      contracts/
      graph/
      workflow/
      adapters/
        hermes/
        claude/

Turborepo is optional. Start with pnpm scripts unless build graph complexity justifies it.

## Scripts

Expected future commands:

    pnpm dev
    pnpm test
    pnpm typecheck
    pnpm lint
    pnpm build
    pnpm check

`pnpm check` should run lint, format check, typecheck, unit tests, and documentation checks. Exact implementation is deferred.

## Rejected choices

- Postgres: unnecessary for one local user.
- Redis: the SQLite lease queue is sufficient.
- Kafka: no distributed event bus is needed.
- Electron: heavier than local web plus optional Tauri.
- Direct browser WebSockets: SSE is simpler for replayable server-to-client events.
- Prisma: Drizzle is a better fit for explicit SQLite control and lightweight local runtime.
- A component marketing system: the product UI needs dense product patterns, not landing-page layouts.

## Version policy

Do not pin exact versions in planning documents. At implementation start:

1. Check current stable releases.
2. Check security advisories.
3. Pin the selected versions in the lockfile.
4. Record provider-tested Hermes and Claude Code versions.

## Performance targets

### UI

- Node card and column interaction completes in under 100 ms without network wait.
- Live event display updates in under 200 ms from engine broadcast under normal local load.
- Assistant deltas never trigger a full-board rerender.
- Event lists render a bounded number of DOM rows through virtualization.
- Graph view culls offscreen nodes and defers heavy inspector panels.
- Core UI remains usable with hundreds of nodes and thousands of events.
- Use scoped stores, memoized expensive views, coalesced deltas, and direct imports for heavy graph code.

### Backend

- Local API reads remain responsive during active provider streaming.
- Per-client and per-run queues are bounded.
- Slow SSE consumers apply backpressure without blocking other clients.
- Raw provider streams are written incrementally to disk.
- Event persistence uses safe batching and indexed queries.
- Provider parsing and file I/O stay off the request-critical path.
- Concurrency limits are enforced per provider, model when required, and node.

### Verification

- Synthetic stream tests measure UI rerender scope and event latency.
- Slow-consumer tests measure bounded memory and replay correctness.
- Load tests cover concurrent fake provider streams.
- Performance regressions fail the same checks as functional regressions.
- No network dependency for core local UI startup.
