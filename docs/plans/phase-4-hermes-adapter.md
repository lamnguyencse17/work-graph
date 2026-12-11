# Phase 4 — Hermes Adapter Implementation Plan

**Status:** Tasks 1-7 implemented; post-remediation gates and thermos closure adjudication are complete. Task 8 live smoke remains gated on explicit operator authorization.

**Baseline:** `feat/work-graph-implementation` at Phase 4 plan commit `8eaf343` (Phase 3.1 hardening: `aa1d094`).

**Goal:** A bounded Hermes Tier 2 one-shot run streams normalized activity through the existing Work Graph provider contract, records the immutable profile/model snapshot and provider session id, classifies terminal outcome, and supports resume/continuation without simulating unsupported live input.

**Authoritative sources read for this plan:**

- `MASTER_PLAN.md:649-658` — Phase 4 scope and exit criteria.
- `docs/adapters/hermes.md:33-57,75-89,136-157` — Tier 2 surface, event mapping, safety, verification.
- `packages/contracts/src/provider.ts:68-114` — profile/model/capability contract.
- `packages/contracts/src/event.ts:26-124,179-323` — event vocabulary, scopes, payload schemas.
- `hermes chat --help` against Hermes v0.23.4 (2026.9.24): `--format stream-json`, `--query-file`, `--resume`, `--in`, `--toolsets`, `--max-turns`, `--run-budget`, `--source`.
- `~/.hermes/hermes-agent/hermes_cli/stream_json.py:1-111` — JSONL protocol.
- `~/.hermes/hermes-agent/tests/hermes_cli/test_stream_json.py:15-137` — protocol fixtures and terminal semantics.

## Verified capability decision

Hermes v0.23.4 is Tier 2:

- One-shot streaming: `hermes chat --oneshot --query-file <file> --format stream-json`.
- Stable stdout protocol: one JSON object per line, always ending in `result`, with `system/init`, `text`, `tool_use`, `tool_result`, and `result`.
- Session identity: `system/init.session_id` and `result.session_id`; `session_id: <id>` also on stderr.
- Resume: `hermes chat --resume <session_id> --in <workspace>`.
- No mid-run steering or answer input on this surface. Questions must use the continuation path.
- Usage: `result.tokens` exposes input/output/total/cache-read/cache-write counters.
- Capability tier is detected, not assumed: persist `tier2_stream_json` only when the installed `chat --help` advertises the required flags.

## Invariants

1. Raw provider output is untrusted data. It never changes policy, retry classification, workspace scope, or approval state.
2. Work Graph never copies Hermes credentials, reads its `.env`, or passes `--api-key`.
3. Work Graph secrets (`LOCAL_TOKEN`, `WORK_GRAPH_*`) are removed from the child environment.
4. The child runs in the run workspace with `--in`; this scopes cwd/session lookup, not the OS. Terminal/filesystem/network capability comes from the operator-approved Hermes profile and toolsets, and worker runs must exclude Hermes Kanban, messaging, and delegation tooling.
5. Every run carries the immutable Hermes profile name, model, provider, capability tier, and Hermes version snapshot.
6. Provider session id is written only by the current lease owner, in a transaction that verifies `running` status and an unexpired lease.
7. `--yolo`, `--accept-hooks`, and `--ignore-user-config` are never emitted by the adapter.
8. A process that exceeds `--run-budget` is terminated and settled as failed with `provider_timeout`, never left running.
9. Raw JSONL is local-only, bounded, and excluded from events; events carry only normalized fields.
10. No live provider process starts without explicit operator authorization and a scratch workspace.

## Design

### Provider contract extension

Extend `RunProviderOutput` from two data variants to a discriminated union:

```text
assistant.message.delta  { text }
progress                 { ... }                  // mapped to bounded run.progress event
assistant.message.completed { text }
tool.started             { tool_name, tool_call_id?, input? }
tool.finished            { tool_name, tool_call_id?, output, duration_ms, is_error }
usage.recorded           { ... }
session                  { session_id }           // control output, never an event
completion               { summary }              // control output, supplies run.completed
```

`session` and `completion` are consumed by the supervisor; neither is appended to the event store. Every data variant still passes the existing payload schema before persistence.

### Module layout

```text
apps/engine/src/providers/hermes/
  discovery.ts       profile/model/version/capability discovery through the CLI
  stream-parser.ts   pure JSONL line -> normalized output or typed parse error
  provider.ts        RunProvider implementation: spawn, stream, abort, stderr, raw log
  factory.ts         platform routing, discovery wiring, and compiled workflow brief
```

- `discovery.ts` executes only `hermes --version`, `hermes profile list`, `hermes --profile <name> config get model.default`, and `... model.provider`. It parses no human help text beyond presence of the required flags from `hermes chat --help`.
- `stream-parser.ts` has no child-process or filesystem dependency and is tested entirely from fixture lines.
- `provider.ts` owns process lifecycle and passes the compiled worker brief through `--query-file`, never a shell string.

### Hermes invocation

```text
hermes --profile <profile>
  chat --oneshot
  --query-file <compiled-brief-file>
  --format stream-json
  --model <snapshot-model>
  --provider <snapshot-provider>
  --toolsets <profile-toolsets>
  --max-turns <profile-max-turns>
  --run-budget <profile-run-budget-seconds>
  --source tool
  --in <workspace-path>
```

Optional `--resume <session_id>` for a continuation run whose predecessor recorded a provider session id. No `-q` text, no shell interpolation, no credential argument.

### Event normalization

| Hermes JSONL                                       | Work Graph output                                                                                          |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `system/init`                                      | `session` with `session_id`; records reported model for mismatch detection                                 |
| `text`                                             | `assistant.message.delta` with `{text}`                                                                    |
| `tool_use`                                         | tool.started with `tool_name` and optional `tool_call_id`; raw input stays in the raw JSONL                |
| `tool_result`                                      | tool.finished with `tool_name` and optional `tool_call_id`; error status in `run.progress` when `is_error` |
| `result`                                           | `usage.recorded` with numeric `tokens`; terminal text becomes completion summary                           |
| `result.replay_gap = true`                         | `assistant.message.completed` with the complete `result.text`, plus `run.progress` diagnostic              |
| non-zero `exit_code` or `result.error`             | terminal failure by supervisor                                                                             |
| malformed line, truncated stream, missing `result` | `ProviderRunError("invalid_provider_stream", "non_retriable")`                                             |
| process timeout / caller abort                     | `provider_timeout` / `provider_interrupted`, both `retriable`                                              |

Deltas remain verbatim; the parser must reproduce `"".join(text)` byte-for-byte from the protocol fixture.

### Profile and model discovery

Return a typed `HermesProfileSnapshot`:

```text
{
  name, version, model, provider, capabilities: {
    streaming: true, session_identity: true, resume: true,
    mid_run_input: false, usage: true
  }
}
```

Discovery fails closed with `EXECUTOR_UNAVAILABLE` when the profile, model, required flags, or version cannot be read. No fallback to an unverified model.

## Tasks

### Task 1 — Extend the provider output contract

**Files:**

- Modify: `packages/contracts/src/provider.ts`
- Test: `packages/contracts/test/provider.test.ts`

1. Add the discriminated `RunProviderOutput` variants above and reject unknown types.
2. Add `session` as control output with a non-empty session id.
3. Keep every event-producing variant payload-schema validated.
4. RED: unknown variant and empty session id fail. GREEN: all variants parse.

**Verify:** `pnpm --filter @work-graph/contracts test` — new cases pass, no existing contract regressions.

### Task 2 — Persist provider session identity under lease ownership

**Files:**

- Modify: `apps/engine/src/runtime/queue.ts`
- Modify: `apps/engine/src/runtime/supervisor.ts`
- Test: `apps/engine/test/runtime-supervisor.test.ts`, `apps/engine/test/runtime-queue.test.ts`

1. Add `setProviderSessionOwned(runId, owner, now, sessionId)` requiring `running`, current owner, unexpired lease, non-null start, null end.
2. Handle `session` output inside the existing provider-output transaction boundary; do not emit an event.
3. Add a stale-owner test and a duplicate/updated session test.
4. Keep raw output publication after commit only.

**Verify:** focused supervisor/queue suites pass; stale lease cannot set the session id.

### Task 3 — Hermes discovery and capability detection

**Files:**

- Create: `apps/engine/src/providers/hermes/discovery.ts`
- Test: `apps/engine/test/providers/hermes-discovery.test.ts`

1. Inject a command runner; no test spawns Hermes.
2. Fixture `hermes --version`, `profile list`, and config-get outputs.
3. Capability detection requires `--format {text,stream-json}`, `--resume`, `--query-file`, and `--run-budget` in help.
4. Reject missing model/provider/profile with stable adapter errors.
5. Assert no command reads config files, `.env`, keys, or tokens.

**Verify:** discovery suite passes with real output fixtures and one malformed-help case.

### Task 4 — Pure Hermes JSONL normalization

**Files:**

- Create: `apps/engine/src/providers/hermes/stream-parser.ts`
- Test: `apps/engine/test/providers/hermes-stream-parser.test.ts`

1. Port the protocol fixture from `test_stream_json.py`: init, two whitespace-sensitive text deltas, parallel tool calls, capped tool result, usage result.
2. Assert exact text reconstruction and tool pairing by `tool_call_id`.
3. Enforce a 64 KiB line cap and reject non-object/unknown JSONL records.
4. Handle `replay_gap` without duplicating deltas.
5. Missing terminal `result` raises `invalid_provider_stream`.

**Verify:** parser suite passes; no child process or network.

### Task 5 — Hermes process provider

**Files:**

- Create: `apps/engine/src/providers/hermes/provider.ts`
- Test: `apps/engine/test/providers/hermes-provider.test.ts`

1. Spawn with `execFile`-style argv, `cwd` = workspace, no shell.
2. Scrub `LOCAL_TOKEN` and every `WORK_GRAPH_*` key; keep Hermes profile auth resolution internal.
3. Stream stdout line-by-line through the parser; cap stderr at 64 KiB; write raw JSONL under a run-scoped engine path outside the node workspace and never into events.
4. Abort kills the process group and waits for close. A run-budget expiry throws `provider_timeout`; a caller abort throws `provider_interrupted`. Both are retriable, and the supervisor's cancellation path suppresses settlement as `run.cancelled`.
5. Fake executable fixture records argv/env and emits the protocol JSONL; tests assert exact argv, scrub, terminal classification, malformed stream, and abort.
6. No test invokes the real `hermes` binary.

**Verify:** provider suite passes; `ps` shows no child after abort.

### Task 6 — Wire the adapter into executor resolution

**Files:**

- Modify: `apps/engine/src/runtime/supervisor.ts`
- Create: `apps/engine/src/providers/hermes/factory.ts`
- Modify: `apps/engine/src/server.ts`
- Modify: run/database contracts and migration for provider runtime identity
- Test: `apps/engine/test/server-runtime.test.ts`, real Fastify SSE smoke

1. Resolve platform `hermes` to the Hermes provider; keep the simulated provider for tests.
2. Persist the profile/model/version/capability snapshot on the run (migration if the existing executor snapshot cannot express it).
3. Emit normalized deltas/tools/usage through the real Fastify/SSE path.
4. Re-run the existing server-runtime smoke with the fake executable, not a real provider.

**Verify:** `pnpm --filter @work-graph/engine test`; real Fastify SSE smoke passes and event order remains `queued -> started -> deltas/tools/usage -> completed`.

### Task 7 - Docs, gates, review, and commit

**Files:**

- Modify: `docs/adapters/hermes.md`, `docs/event-contract.md`, `docs/api-contract.md`, `PROGRESS.md`

1. Record the verified v0.23.4 surface and Tier 2 limitations.
2. Document the control `session` and `completion` outputs, raw-stream location, and capability fields.
3. Update PROGRESS only with commands actually run and counts.
4. Run the repository gate, source-only secret scan, and thermos closure review.
5. Commit one verified Phase 4 code/docs change; no push unless requested.

**Verify:** docs agree with source constants; `pnpm check`, build, secret scan, and closure review pass.

### Task 8 — Authorized bounded live smoke

**Gate:** explicit operator go-ahead immediately before this task. Do not start it from Task 1-7 approval.

1. Use one disposable Hermes profile and a new scratch workspace.
2. Bounded read-only brief: list files and summarize; no writes, no network, no Kanban tooling.
3. `--max-turns 2`, `--run-budget 120`, `--source tool`.
4. Observe init/text/result, record model/session id/usage, verify terminal completion and no credential values in the event store or raw log.
5. Interrupt one run and verify process termination; resume the recorded session once; then delete the scratch workspace.
6. Report the exact Hermes version, profile, model, tier, event sequence, duration, and any capability that did not appear.

**Verify:** live transcript plus durable run/events show the sequence; no child remains.

## Verification gate

- `pnpm check` — all tests, typechecks, lint, format.
- `pnpm build`.
- Source-only gitleaks after removing generated output.
- Real Fastify SSE smoke with the fake Hermes executable.
- Thermos closure review before commit.
- One commit for Phase 4 code/docs; no push unless requested.

## Known pitfalls

- `--format stream-json` requires `-q/--query` (or `--query-file`) and cannot combine with `--tui`; use `--oneshot`.
- `result` is the only terminal truth. Do not infer completion from process exit alone; a missing `result` is a malformed stream.
- `result.text` duplicates streamed `text`; emitting both creates duplicate assistant content.
- `tool_use` may omit `input`; parallel same-name calls require `tool_call_id`.
- Whitespace deltas are meaningful.
- Hermes profile auth is resolved by Hermes; the adapter must not read `.env` or pass keys.
- A resumed session keeps its original system context; do not resume across a profile/model snapshot change.
- `--resume latest` is ambiguous under parallel runs; always use the recorded session id.
- A child inherits the engine's environment unless scrubbed.
- Raw JSONL may contain source code; keep local, bounded, and out of events.

## Thermos adjudication

The first Phase 4 thermos wave returned `REQUEST_CHANGES` from both reviewers. The parent reproduced the stream/session probes and added failing regressions before remediation.

| Finding                                                                                                 | Resolution                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| High: cross-config failure could pair an old session with a newly persisted profile/provider            | Validate resume identity before snapshot persistence; compare-and-set session/snapshot writes; clear mismatched inherited identity under the current lease. A three-manual-run Fastify regression proves the next retry starts fresh. |
| Medium: stream identity was optional and could change between init/result                               | Require exactly one valid init before other records, pin its session id, require the same terminal id, and reject records after terminal.                                                                                             |
| Medium: credential-shaped session ids could reach SQLite/API/argv                                       | Add a bounded 128-character safe-format schema with credential validation; enforce it in provider output, run contracts, and queue writes.                                                                                            |
| Medium: Hermes terminal text was discarded                                                              | Add bounded `completion` control output and use it as the `run.completed` summary without duplicating assistant deltas.                                                                                                               |
| Medium: compiled brief bypassed raw-file bounds                                                         | Cap the UTF-8 brief at 1 MiB before file creation and fail non-retriably.                                                                                                                                                             |
| Low: accepted run budgets could overflow Node timers                                                    | Require safe integers and cap budgets at 2,147,483 seconds in config and provider construction.                                                                                                                                       |
| Quality: provider identity was structurally mutable                                                     | Require all-or-none runtime snapshots, pin first session/snapshot writes, and make repository updates preserve recorded identity.                                                                                                     |
| Quality: provider protocol handling inflated the supervisor                                             | Extract `runtime/provider-execution.ts`; keep lease, heartbeat, cancellation, and settlement in the supervisor.                                                                                                                       |
| Quality: providers imported the supervisor                                                              | Move the provider contract/error to `runtime/provider.ts` and remove the supervisor re-export.                                                                                                                                        |
| Quality: missing executor profile silently received defaults                                            | Require the referenced profile and fail closed while compiling the brief.                                                                                                                                                             |
| Quality: owned-running predicate was duplicated                                                         | Reuse one SQL predicate for event, session, snapshot, and identity-clear writes.                                                                                                                                                      |
| Closure High: Hermes runs fell open to the simulated provider when Hermes was not configured            | Server injects an explicit fail-closed factory; a provider factory that returns no adapter now fails `executor_unavailable` instead of falling back. Fastify regression covers the unconfigured server.                               |
| Closure Medium: provider-originated session rejection retained the poisoned session                     | Failure settlement clears the inherited identity for `provider_session_mismatch` and `provider_model_mismatch`. A three-manual-run fake-child regression proves the next run does not receive `--resume`.                             |
| Closure Low: discovery scrubbed credentials case-sensitively                                            | Both discovery and provider children now share `providers/hermes/environment.ts`.                                                                                                                                                     |
| Closure quality: identity writes were positional and classification duplicated                          | Snapshot writes take one `ProviderRuntimeSnapshot`; writes classify ownership and identity from one SELECT inside the queue transaction; identity-write resolution is one helper.                                                     |
| Closure quality: repository compared capabilities by JSON text                                          | Compare parsed capability records with `isDeepStrictEqual`.                                                                                                                                                                           |
| Closure spec: plan/docs drift on output union, counts, abort semantics, session format, capability keys | Plan and adapter docs now match the implemented contracts.                                                                                                                                                                            |

Parent adjudication: the four flat `provider_*` run fields remain the documented wire and SQLite shape. Converting them to a nested run property would break the just-published run contract and migration for no behavioral gain; all-or-none is enforced by `runSchema`, repository immutability, and compare-and-set writes. The remaining duplication is accepted structural debt, not a correctness blocker.

Parent self-review also added case-insensitive child-environment scrubbing and run-directory symlink coverage. Post-remediation `pnpm check` passed 45 files / 1,400 tests with lint, formatting, and all five workspace typechecks; `pnpm build` passed; source-only gitleaks scanned ~1.54 MB with no leaks; `git diff --check` exited 0. Closure review returned `REQUEST_CHANGES`; every correctness, security, and spec finding is closed with a regression, and the remaining structural duplication is parent-adjudicated above.

## Implementation evidence

- `pnpm check` — exit 0; 45 test files, 1,400 tests; all workspace typechecks, ESLint, and Prettier passed.
- `pnpm build` — exit 0; Next.js 16.4.6 production build and engine TypeScript build passed.
- Source-only `gitleaks detect --source . --no-git` — exit 0; ~1.54 MB scanned, no leaks found.
- `git diff --check` — exit 0.
- Real Fastify/SSE fake-provider integration — exit 0; queued/started/deltas/tools/usage/completed ordering, durable session/runtime identity, and raw-stream isolation passed.
- Thermos correctness/security and code-quality review — initial and closure passes returned `REQUEST_CHANGES`; correctness/security/spec findings were fixed with regressions, remaining structural duplication was parent-adjudicated, and the post-fix gate is green.

No live Hermes provider process has run. Raw test artifacts stayed in temporary directories and were removed by test cleanup.

## Open gate

Live smoke execution is the only open operator gate. All Tasks 1-7 are deterministic and fake-provider tested; Task 8 waits for explicit authorization.
