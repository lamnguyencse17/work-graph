# Phase 2 Plan - Board and Graph Projections

## Target

Deliver a local-only Next.js product shell over the Phase 1 engine: authenticated board/node/edge APIs, shared board and graph projections, per-node executor/reviewer controls, and a common inspector. No provider execution or SSE serving yet.

## Steps

1. Engine HTTP boundary -> verify: Fastify inject tests cover health, token auth, Origin checks, validation, boards/nodes/edges, and stable errors.
2. Next.js shell and tokens -> verify: loopback-only dev/start scripts, build/typecheck, accessible shell, design tokens from docs/design-system.md.
3. Shared board state and API client -> verify: typed client, selection state, deterministic transforms, component tests.
4. Board and inspector -> verify: cards expose platform/model/reviewer/run/attention/retry; selectors and valid transitions work; keyboard alternatives exist; dialogs trap focus and restore it.
5. Graph projection -> verify: React Flow + ELK layout, typed edges, selection sync, fit/minimap, responsive focused-node mode; metadata-only updates preserve layout and viewport.
6. E2E/performance/review -> verify: Playwright board/graph consistency, mutation API flow, large-board smoke, thermos/spec review, secret scan; stale-response, mobile, focus, proxy Host/Origin/body-limit, and topology-cache regressions are covered.

## Boundaries

- apps/engine: HTTP server and routes only; reuse repositories and contracts.
- apps/web: Next.js UI, API client, view models, components, tokens, E2E.
- No team features, provider processes, SSE endpoint, or direct Hermes storage access.
- Local token comes from environment; never commit or log it.
- Bind web and engine to 127.0.0.1.
- Raw provider output is absent in Phase 2.

## Verification criteria

- `pnpm check` passes with web included.
- `pnpm build` passes.
- Engine route tests execute real Fastify injection against temporary migrated SQLite.
- Playwright drives a real browser against a local server with seeded temporary data.
- Board and graph show the same selected node and state.
- No credential pattern or secret is committed.

## Verified evidence

- `pnpm check`: 34 files, 1,260 tests; lint, format, and all five package typechecks passed.
- `pnpm build`: Next.js and engine production builds passed.
- Playwright: 2 Chromium tests passed against loopback engine/web services, covering board/graph mutations, shared selection, mobile board creation, dialog focus, and drag-control contrast.
- Large-board transform smoke: 10,000 nodes and 9,999 edges grouped in 10.36 ms; topology key built in 9.40 ms with all entries preserved.
- Engine graph route asserts one repository snapshot per response.
- Gitleaks source scan: no leaks; `git diff --check` passed.
