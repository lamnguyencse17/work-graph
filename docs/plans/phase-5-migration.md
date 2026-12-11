# Phase 5A Task 3 — Stage-node backfill and invariants

**Date:** 2026-11-30

**Branch:** `feat/work-graph-implementation`

**Baseline:** `327327e` plus committed inspector fix `6d387f5` and ACP spike `6275163`

## Goal

Expand every legacy column into one stage node, map work nodes and policy versions to that stage, and abort atomically on inconsistent legacy data.

## Source facts

- `nodes.type` still allows only `task|milestone|decision|review|artifact`; stage nodes cannot be persisted yet.
- `nodes.column_id` is still `NOT NULL`; canonical work nodes may be interstitial with no stage.
- `policy_versions.column_id` references `columns.id`; writing a collided stage id there would violate the foreign key and break current policy readers.
- Drizzle wraps all migrations in one transaction, so `PRAGMA foreign_keys = OFF` must be set before the runner begins that transaction.

## Design

1. Add a hand-written migration that rebuilds `nodes` with:
   - `type = 'stage'` allowed;
   - nullable legacy `column_id`;
   - checks tying `kind`, `type`, `stage_json`, and `stage_node_id` together.
2. Disable foreign keys before Drizzle opens its migration transaction, use the standard replacement-table pattern, restore the prior pragma afterwards, and verify `foreign_key_check`. SQLite ignores `foreign_keys=OFF` when it is issued inside the transaction.
3. Add nullable `policy_versions.stage_node_id REFERENCES nodes(id) ON DELETE CASCADE`. Keep `column_id` populated during the compatibility window.
4. Add an explicit `backfillStageNodes(handle)` command. Do not mutate data during `openDatabase`; callers run it after migrations and can verify the returned mapping.
5. Preflight the complete mapping inside one transaction:
   - reuse the column id when free;
   - otherwise choose `<column_id>__stage`, then deterministic `__2`, `__3` suffixes;
   - reject duplicate stage projections, cross-board references, missing columns, and conflicting existing stage references;
   - preserve null `column_id` work nodes as interstitial nodes.
6. Insert stage nodes with the full stage contract in `stage_json`, then set work-node `stage_node_id` and policy-version `stage_node_id` from the mapping.
7. Make the command idempotent. A rerun reuses the existing stage projection and verifies all backfilled references.

## Invocation

Run the backfill explicitly after `openDatabase` has applied migrations:

```ts
const handle = openDatabase(databasePath);
try {
  const result = backfillStageNodes(handle);
  console.log(Object.fromEntries(result.columnToStageId));
} finally {
  closeDatabase(handle);
}
```

Do not call it during `openDatabase`; keeping data mutation explicit lets the operator inspect the mapping and prevents a surprising startup rewrite.

## Files to change

- `apps/engine/src/db/schema.ts`
- `apps/engine/src/db/backfill-stage-nodes.ts` (new)
- `apps/engine/migrations/0003_stage_node_contract.sql` (new)
- `apps/engine/migrations/meta/_journal.json`
- `apps/engine/migrations/meta/0003_snapshot.json`
- `apps/engine/test/stage-migration.test.ts` (new)

## Verification

- `pnpm --filter @work-graph/engine test -- stage-migration.test.ts`
  - 11 tests passed;
  - two boards, an id collision, an interstitial node, dependent edge, dependent run, and policy versions migrate with exact counts;
  - missing and cross-board column references abort without writes;
  - a late invalid stage config rolls back earlier stage inserts;
  - duplicate stage projections and conflicting policy-stage references abort;
  - rerun is idempotent;
  - stage/work database invariants reject impossible rows.
- `pnpm --filter @work-graph/engine test -- db.test.ts`
- `pnpm --filter @work-graph/engine typecheck`
- `pnpm check`
- `pnpm build`
- `pnpm exec drizzle-kit check --config drizzle.config.ts`
- `git diff --check`
- source-only gitleaks scan

## Verification evidence

- RED: the focused suite first failed because `../src/db/backfill-stage-nodes` did not exist.
- Migration correction: `legacy_alter_table = ON` left table-qualified CHECK expressions invalid; the final migration disables foreign keys before Drizzle's transaction and uses the replacement-table pattern.
- Focused stage migration suite: 11/11 passed. Removing the transaction, duplicate-stage guard, or policy mismatch guard individually produced the expected RED assertion.
- Full `pnpm check`: 47 files / 1,425 tests passed; all workspace typechecks, lint, and formatting passed.
- `pnpm build`, `drizzle-kit check`, document Prettier check, `git diff --check`, and source-only gitleaks all passed.
- Independent review: migration-safety review returned no findings; backfill review found two test-adequacy gaps, both now covered by RED/GREEN regression tests.

## Success criteria

- Every column has exactly one same-board stage node.
- Every non-null work-node `column_id` maps to the expected stage node.
- Every column-scoped policy version points at the same stage node.
- Legacy columns, node ids, edges, runs, and board-wide policy versions remain intact.
- Any mismatch rolls back the entire backfill.
- Stage nodes satisfy the canonical `kind/type/stage` contract at the database boundary.

## Known pitfalls

- A generated table rebuild can cascade-delete edges and other dependent rows.
- Updating `policy_versions.column_id` to a collided stage id breaks its current foreign key and legacy readers.
- SQLite foreign-key pragmas cannot be disabled inside Drizzle's migration transaction.
- Collision ids must be deterministic and checked against the complete node-id set, not allocated incrementally from mutable state.
