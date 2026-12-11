# Phase 1 Implementation Plan - Graph and Workflow Core

Date: 2026-11-28

Goal: establish the deterministic graph, workflow, persistence, and retry/reviewer contracts without UI or provider execution.

Architecture: pnpm TypeScript monorepo. Pure packages own graph and workflow logic. Fastify engine owns SQLite persistence. Vitest covers unit and integration behavior.

Tech stack: TypeScript, pnpm, Vitest, Zod, Drizzle, SQLite.

## Tasks

### 1. Workspace and tooling

Files:

- Create: `package.json`
- Create: `pnpm-workspace.yaml`
- Create: `tsconfig.base.json`
- Create: `vitest.config.ts`
- Create: `.env.example`
- Create: package manifests for `apps/engine`, `packages/contracts`, `packages/graph`, `packages/workflow`
- Create: package-level TypeScript and Vitest configs

Verification: `pnpm install --frozen-lockfile` after lockfile creation, `pnpm typecheck`, and `pnpm test` execute nonzero real cases.

### 2. Shared contracts

Files:

- Create: `packages/contracts/src/{node,edge,column,run,event,interaction,provider,transition,index}.ts`
- Create: `packages/contracts/test/*.test.ts`

Requirements:

- Platform is `hermes | claude`.
- Nodes carry executor platform/profile/model, reviewer profile, review requirement, and retry policy.
- Runs snapshot platform/model and retry linkage.
- Events include retry and reviewer event types.
- Transition proposals and interactions use strict Zod schemas.

Verification: schema tests accept valid payloads and reject missing platform/model/run ownership fields.

### 3. Graph package

Files:

- Create: `packages/graph/src/{types,ready,cycle,descendants,critical-path,index}.ts`
- Create: `packages/graph/test/*.test.ts`

Requirements:

- Blocking cycles are rejected.
- Readiness evaluates required blocks, artifacts, reviews, interactions, executor resolution, and workspace availability.
- Reopen invalidation returns affected descendants.
- Critical path handles independent lanes and fan-in.

Verification: deterministic tests cover cycle rejection, readiness promotion, invalidation, and fan-in path selection.

### 4. Workflow package

Files:

- Create: `packages/workflow/src/{column-policy,compile-brief,validate-transition,default-columns,index}.ts`
- Create: `packages/workflow/test/*.test.ts`

Requirements:

- Columns combine guide text with structured policy.
- Executor and reviewer resolution follows node, column, board precedence.
- Transition validation enforces ownership, allowed states, graph readiness, evidence, checks, and reviewer separation.
- Retry classification is deterministic.

Verification: tests prove invalid transitions leave state unchanged, reviewers cannot self-approve, and retry classification covers all four classes.

### 5. Engine persistence

Files:

- Create: `apps/engine/src/db/{client,migrate,schema}.ts`
- Create: `apps/engine/src/graph/{repository,readiness,traversal,validation,invalidation}.ts`
- Create: `apps/engine/src/workflow/{repository,compiler,validator,transitions}.ts`
- Create: `apps/engine/test/**/*.test.ts`

Requirements:

- SQLite WAL, foreign keys, busy timeout, and migrations.
- Tables match `MASTER_PLAN.md`.
- Transactional node/edge/run mutations.
- One active run per node.
- No provider secrets stored.

Verification: integration tests migrate a fresh database, persist and query graph state, reject cycles, and enforce one active run.

### 6. Phase gate

Commands:

- `pnpm test`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm check`
- Secret scan over tracked and untracked files.

Review:

- Spec compliance reviewer.
- Thermos bug/security reviewer.
- Thermos code-quality reviewer.

Success criteria:

- All tests execute and pass.
- Typecheck exits zero.
- No credentials or sensitive data are present.
- No UI or provider code exists.
- Reviewer separation and retry classification are proven.
- Thermos has no open critical or high findings.
