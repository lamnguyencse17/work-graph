# Phase 5A Task 4 — Repository Projection Implementation Plan

**Goal:** Make stage and work nodes the repository source of truth. Keep current graph DTO adapters only for existing callers; do not support pre-backfill rows.

**Architecture:** Add canonical stage/work mappers and repository methods. `createStageNode`, `createWorkNode`, `getNode`, `listPlacedNodes`, `updateWorkNode`, and `loadGraphSnapshot` remain thin DTO adapters, not legacy-data fallbacks. Column reads project from stage nodes. The columns mirror is maintained transactionally only because current workflow and HTTP consumers still read it. Work writes derive physical `column_id` strictly from `stage_node_id`.

**Tech Stack:** TypeScript, Drizzle ORM, SQLite, Zod, Vitest.

## Source facts

- `apps/engine/src/graph/types.ts` does not exist.
- `GraphRepository` currently has no `updateColumn` or `moveNode` method.
- `nodeSchema` is the placed-work compatibility contract and requires `column_id`.
- `workNodeSchema` and `stageNodeSchema` are the canonical contracts.
- `GraphSnapshot.nodes` is `readonly Node[]`; graph algorithms, HTTP handlers, runtime code, and UI consume that legacy shape.
- Task 3 added canonical storage and backfill. Task 4 requires that backfill to have run; raw rows without `stage_node_id` are unsupported.
- Current workflow, run-command, and HTTP code still read the columns mirror, so canonical stage writes keep it synchronized transactionally.

## Files to change

- Modify `apps/engine/src/db/mappers.ts`
  - Add `mapStageNode`, `mapWorkNode`, and stage-to-column projection.
  - Keep `mapNode` as the placed-work compatibility mapper.
- Modify `apps/engine/src/graph/repository.ts`
  - Persist canonical fields.
  - Add canonical stage/work CRUD and `moveNode`.
  - Make legacy column reads project from stage nodes.
  - Keep legacy writes and graph snapshots compatible.
- Modify `apps/engine/test/graph-repository.test.ts`
  - Add canonical persistence, projection, movement, mirror, immutability, edge, and rejection tests.
- Modify `apps/engine/test/http/server.test.ts`
  - Mutate stage policy through the canonical repository and assert rejected transitions have no side effects.
- Modify `apps/engine/test/runtime-supervisor.test.ts`
  - Seed canonical stage references instead of pre-backfill rows.
- Modify `docs/plans/phase-5-node-column-session-model.md`
  - Record the source-driven Task 4 replan.
- Modify `PROGRESS.md` after verification.

## Tasks

### Task 1 — Canonical mapping and stage projection

Write failing tests for:

1. A stage node round-trips every canonical field.
2. `getColumn` and `listColumns` project stage-node fields, not stale legacy column fields.
3. Stage nodes do not appear in `listPlacedNodes`; work nodes do not appear in `listColumns`.

Verify RED with the focused repository suite, then add the smallest mapper/repository changes to pass.

### Task 2 — Canonical work persistence and movement

Write failing tests for:

1. A placed work node persists `kind`, `stage_node_id`, `order`, and a null `stage`.
2. An interstitial work node round-trips with `stage_node_id = null`.
3. `moveNode` updates `stage_node_id` and the legacy `column_id` alias together.
4. A missing, non-stage, or cross-board stage reference is rejected before writing.

Verify each case independently, then implement canonical work values and stage-reference validation.

### Task 3 — Stage updates and compatibility adapters

Write failing tests for:

1. `updateStageNode` persists stage configuration and ordering.
2. Legacy `createColumn` writes both records atomically.
3. `createWorkNode` and `updateWorkNode` carry the canonical stage reference.
4. A legacy board snapshot remains equivalent for placed work nodes and projected columns.

Verify RED/GREEN, then implement the adapters without changing HTTP or UI contracts.

### Task 4 — Review hardening

Write failing tests for:

1. Canonical stage creation and mirror conflicts are atomic.
2. Stage board changes are rejected without mutation.
3. Stage and interstitial nodes cannot be edge endpoints.
4. A rejected HTTP transition leaves placement, transitions, and events unchanged.

Verify each case independently, then implement the smallest guards.

## Verification

- `pnpm --filter @work-graph/engine test -- graph-repository.test.ts`
- `pnpm --filter @work-graph/engine typecheck`
- `pnpm check`
- `pnpm build`
- `pnpm exec drizzle-kit check --config ../../drizzle.config.ts`
- Prettier, `git diff --check`, and source-only gitleaks.

## Verification evidence

Verified on 2026-11-30 against the uncommitted Task 4 tree on `d305278`:

- `pnpm --filter @work-graph/engine test -- graph-repository.test.ts`: 39/39 passed.
- `pnpm --filter @work-graph/engine test`: 304/304 passed across 17 files.
- `pnpm check`: lint, formatting, workspace typechecks, and 1,444/1,444 source tests passed across 47 files.
- `pnpm build`: web and engine builds passed.
- `pnpm exec drizzle-kit check --config ../../drizzle.config.ts`: passed.
- `git diff --check`: passed.
- Gitleaks stdin scan: all six changed files clean.

## Review evidence

- Read-only batch `deleg_8b4d3f05` returned five distinct concerns: canonical stage mirroring, mutable stage board ownership, invalid edge endpoints, pre-backfill alias erasure, and incomplete rejection assertions.
- Mirror creation/update is transactional and covered by raw-row assertions plus a mirror-conflict rollback test.
- Stage board changes are rejected before writes and covered by a no-mutation test.
- Stage and interstitial edge endpoints are rejected before insert and covered independently.
- The operator removed backward compatibility as a requirement; pre-backfill fallback was deleted rather than repaired. Runtime fixtures now seed canonical stage references.
- The HTTP rejection test now asserts unchanged placement, transition count, and event count.
- Re-review `deleg_9420bd78` found one remaining `mapNode` fallback. The mapper now requires non-null `stage_node_id`; a raw-row regression test proves rejection without mutation. All other re-review checks passed.

## Success criteria

- Canonical stage/work fields persist and round-trip.
- Columns are projected from stage nodes.
- Current DTO adapters synchronize canonical aliases without accepting pre-backfill rows.
- Interstitial work nodes are available through canonical repository methods.
- Stage references are validated for existence, kind, and board ownership.
- Stage board ownership is immutable; edge endpoints are placed work nodes only.
- Canonical stage and mirror writes are atomic.
- No HTTP, UI, provider, or migration behavior changes.

## Known pitfalls

- Do not change `GraphSnapshot.nodes` to `WorkNode[]` in this task; nullable `column_id` cascades into graph algorithms and external DTOs.
- Do not add fallbacks for rows without canonical stage references; Task 3 backfill is a prerequisite.
- Do not let `column_id` become a second source of truth; derive it from `stage_node_id` on work writes.
- Do not silently drop interstitial nodes from canonical reads.
- Keep stage, mirror, and work alias writes transactional where multiple rows are touched.
- Preserve deterministic ordering by `order`, then id.
