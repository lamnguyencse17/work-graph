# Adapter conformance matrix

Every row states what a provider was observed to do, not what its flags suggest. A capability that has no live evidence is marked unmeasured and must be advertised as unsupported; `apps/engine/test/providers/capability-conformance.test.ts` fails when a manifest claims a capability the adapter has no seam for.

Evidence dates: 2026-11-30. Probes: `apps/engine/test/spikes/hermes-acp/probe.py` and `apps/engine/test/spikes/claude-stream-json/probe.py`. Research: `docs/research/hermes-transport.md`, `docs/research/zclaude.md`.

## Transports

| Property             | Hermes stream-json                           | Hermes ACP                                       | Claude stream-json                                             |
| -------------------- | -------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| Transport            | `oneshot_stream_json` (child process, JSONL) | JSON-RPC 2.0 over stdio, `protocolVersion: 1`    | bidirectional stream-json over stdin/stdout (`-p`)             |
| Protocol version     | `tier2-v1`, Hermes `0.23.4`                  | ACP `1`, Hermes `0.23.4`                         | Claude Code `2.1.332`, declared capability array in `init`     |
| Source liveness      | process + stdout; stderr diagnostics only    | handshake answered; session served from the home | `init` record, then one record stream; `rate_limit_event` seen |
| Manifest `transport` | `oneshot_stream_json`                        | `acp`                                            | `bidirectional_stream_json`                                    |

## Capabilities

Supported means observed end to end in a live run. Unsupported means observed absent or impossible in the protocol. Unmeasured means no live evidence either way, so the manifest must say no.

| Capability            | Hermes stream-json | Hermes ACP                                                                                | Claude stream-json                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_identity`    | supported          | supported (uuid session id, provenance)                                                   | supported (uuid `session_id` on every record)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `exact_resume`        | supported          | supported (`session/load` by id)                                                          | supported (`--resume <id>` echoes the same id)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `resume_fallback`     | `none`             | `none`                                                                                    | `none`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `steering`            | unsupported        | unsupported - no ACP method exists                                                        | queued only: a mid-run message runs as the **next turn**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `interrupt`           | supported (cancel) | supported (`session/cancel` → `cancelled`)                                                | supported (control request → `aborted_streaming`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `permission_prompts`  | supported          | one ask carried and answered live, then a stale answer and an unanswered ask both refused | The transport is an MCP tool the adapter hosts per run (`apps/engine/src/providers/claude/prompt-channel.ts`): `--permission-prompts host --permission-prompt-tool mcp__work-graph__ask_permission --mcp-config <per-run file> --strict-mcp-config --permission-mode manual`. Measured 2026-12-08 on 2.1.339 (`docs/research/spike-permission-prompt-tool.md`), then proven live by `apps/engine/scripts/live-dialog-gate.ts`: `host` — `interactions: 1 (answered toolu_01XaqJeiDnfEidMA6tt6U8Nu)`, the command ran, a second answer was refused; `unanswered` — `interrupted: true`, the late answer refused `provider_run_not_live`, the command never ran; `none` — the deny list refused. The capability flipped on that proof. `--permission-mode manual` is part of the contract: without it the default mode ran a call outside the allow list without consulting the tool. `question_prompts` stays false because `AskUserQuestion`'s `answers` shape was never exercised. |
| `question_prompts`    | unsupported        | unmeasured                                                                                | unmeasured                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `plan_dialogs`        | unsupported        | unmeasured                                                                                | unmeasured                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `elicitation`         | unsupported        | unmeasured                                                                                | unmeasured                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `usage`               | supported          | supported (`usage` on the prompt reply)                                                   | supported (`usage` on the result)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `cost`                | unsupported        | unmeasured                                                                                | supported (`total_cost_usd`, `modelUsage`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `context_window`      | `null`             | unmeasured                                                                                | absent from the result record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `structured_activity` | supported          | supported (`tool_call`, `tool_call_update`)                                               | supported (`tool_use`, `tool_result`, `stream_event`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `access_modes`        | `workspace_write`  | provider modes `default` / `accept_edits` / `dont_ask` (unmapped)                         | provider `--permission-mode` (unmapped)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Manifest `access_modes` is the closed alphabet `read_only | workspace_write | full_access`. Provider-native mode names above are evidence, not manifest values. No adapter maps them yet, so `access_modes` stays advisory until a workspace policy reads it.

`source_liveness` means an observed provider turn, not a readable binary: Hermes Tier 2 advertises `unverified` because only its `--help` output was read, while ACP and Claude are verified by executed turns.

## Completion evidence

| Adapter      | Terminal record                                                                           | Interrupt signature                                                  |
| ------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Hermes JSONL | `result` frame from the child process                                                     | run cancelled by the engine; no provider terminal frame              |
| Hermes ACP   | `session/prompt` reply with `stopReason`                                                  | `stopReason: "cancelled"`, turn settled, no orphan process           |
| Claude       | `result` record where `is_error` is false and `terminal_reason` is absent or not an abort | `result` with `terminal_reason: aborted_streaming`, `is_error: true` |

Never key Claude completion on `subtype` alone: a refused run also reports `subtype: "success"` while setting `is_error: true`, zero usage and `api_error` as its terminal reason. The predicate is `is_error` plus `terminal_reason`, and that refused shape is a fixture.

An idle state, stdout silence, and process exit are never completion.

## Prompt and dialog lifecycles

| Stage             | Hermes JSONL                   | Hermes ACP                         | Claude                                                                                    |
| ----------------- | ------------------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------- |
| Accepted          | engine command row, `accepted` | engine command row                 | engine command row                                                                        |
| Delivered         | claimed, handed to the child   | `session/prompt` written           | stream-json user message written                                                          |
| Received          | `run.command.applied`          | reply `stopReason` for that prompt | next-turn `result`, or `--replay-user-messages` echo                                      |
| Dialog resolution | not supported                  | unobserved                         | answered on the permission ask (live); questions, plans and elicitation measured-negative |

A second answer to a resolved dialog is rejected as stale, and a queued prompt must not be written while a dialog is open.

## Human interaction contracts

The engine side of the interaction loop is shipped and provider-independent. An adapter adopts it by declaring a capability; the engine enforces the rest.

| Contract     | Engine behaviour                                                                                                                                                                                                                 | Where it is proven                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Ingestion    | One interaction per adapter request id; a resent dialog is the same row. A dialog the manifest did not advertise is refused, never half-read.                                                                                    | `apps/engine/test/runtime-supervisor.test.ts`, interaction ingestion scenarios |
| Resolution   | First answer wins. A second answer is `COMMAND_INTERACTION_MISMATCH`; a malformed answer is `COMMAND_ANSWER_INVALID` before provider delivery.                                                                                   | interaction resolver cases plus supervisor answer scenarios                    |
| Reviewer     | A completed worker run creates a separate review run naming the run it reviews. A reviewer duplicating the executor's profile, or the same platform and model, is refused with a visible `run.review_refused`.                   | `apps/engine/test/review-plan.test.ts` plus two supervisor scenarios           |
| Continuation | An answer that arrives after its run ended starts a continuation run: copied snapshot, `continuation_of` link, `run.continued` with `late_answer: true`. One continuation per run, bounded depth, refusals recorded as commands. | `apps/engine/test/continuation-plan.test.ts` plus three supervisor scenarios   |

One dialog is now advertised, on Claude, and it is the only one. `CLAUDE_CAPABILITIES.permission_prompts` is true (`apps/engine/src/providers/claude/discovery.ts`); Hermes Tier 2 still declares `question_prompts: false` and `permission_prompts: false`, and Claude's `question_prompts`, `plan_dialogs` and `elicitation` are false too. `apps/engine/test/providers/capability-conformance.test.ts` asserts that a manifest claiming prompts carries the command seam that answers them, and the dialog row above records the live proof: `apps/engine/scripts/live-dialog-gate.ts` on 2.1.339 answered one ask (`interactions: 1`, the command ran), refused a second answer to it, and, with nobody answering, settled the run as interrupted with the late answer refused `provider_run_not_live` and the command never run. `none` mode still proves the deny list is what refuses a withheld tool when no dialog is advertised. The transport is the per-run MCP prompt tool, not a `control_response`: print mode raises no `control_request` (`docs/research/spike-permission-prompt-tool.md`). What remains unmeasured is every other dialog kind — no question, plan, or elicitation round trip has been exercised against this adapter.

A live dialog gate, for any adapter that turns a capability on, must prove:

1. The provider request record carries an id that survives a restart, and the interaction is keyed on it.
2. Exactly one answer is delivered to the same session, and the provider acknowledges it.
3. A second answer is refused as stale and never delivered.
4. A malformed answer is refused before delivery, so the provider never sees a half-answer.
5. The run leaves the waiting state only after the provider acknowledges, and a failure leaves the dialog answerable.
6. An unanswered dialog at terminal settlement expires with its run, so nothing is answerable against a dead session.
7. An answer after settlement starts a continuation rather than reaching the dead session, and is recorded as late.
8. No dialog text, answer, or note reaches a durable payload past its cap; secrets in a dialog are refused at ingestion.

## Unsupported actions

| Action                  | Hermes JSONL | Hermes ACP | Claude                                                                                                            |
| ----------------------- | ------------ | ---------- | ----------------------------------------------------------------------------------------------------------------- |
| Steer a running turn    | rejected     | no method  | queued, not in-flight                                                                                             |
| Answer a permission ask | n/a          | unobserved | answered live on 2.1.339 (MCP prompt tool)                                                                        |
| Answer a question       | n/a          | unobserved | measured-negative: the host prompt tool raises one and cannot answer it (`docs/research/spike-question-shape.md`) |
| Approve a plan          | n/a          | unobserved | measured-negative: no round trip observed                                                                         |
| MCP elicitation         | n/a          | unobserved | measured-negative: no round trip observed                                                                         |
| Context window          | absent       | unmeasured | absent                                                                                                            |

## Manifest values (machine-checked)

`apps/engine/test/docs/conformance-parity.test.ts` reads this table and asserts
each value equals the constant the adapter ships: `HERMES_TIER2_CAPABILITIES`
in `apps/engine/src/providers/hermes/discovery.ts` and `CLAUDE_CAPABILITIES` in
`apps/engine/src/providers/claude/discovery.ts`. A change to either constant
fails the test until this table is updated in the same commit, which is the
only way the two cannot drift.

| Capability          | hermes          | claude          |
| ------------------- | --------------- | --------------- |
| streaming           | true            | true            |
| session_identity    | true            | true            |
| exact_resume        | true            | true            |
| resume_fallback     | none            | none            |
| steering            | false           | false           |
| mid_run_input       | false           | false           |
| interrupt           | true            | true            |
| permission_prompts  | false           | true            |
| question_prompts    | false           | false           |
| plan_dialogs        | false           | false           |
| elicitation         | false           | false           |
| usage               | true            | true            |
| cost                | false           | false           |
| context_window      | null            | null            |
| structured_activity | true            | true            |
| access_modes        | workspace_write | workspace_write |

## Differential conformance suite

`apps/engine/test/providers/conformance-suite.ts` holds one suite that every
adapter runs, stated in adapter-agnostic terms: completion, missing terminal
record, abort before the terminal record, abort after it, a credential on the
launch surface refused before any request, an oversized deliverable clipped and
announced, and environment secrets stripped from what leaves the process. Each
driver only stages the scenario in its own wire format — a stub child for Claude
and Hermes, a loopback endpoint for the OpenAI-compatible adapter — so the suite
asserts facts about settlement, refusal and output rather than internals. Every
output is parsed by `runProviderOutputSchema` inside the suite, which is the
parse the engine applies at append.

| Adapter                      | Driver                         | Scenarios passing |
| ---------------------------- | ------------------------------ | ----------------- |
| Claude (stream-json)         | `provider-conformance.test.ts` | 7 of 7            |
| Hermes (oneshot stream-json) | `provider-conformance.test.ts` | 7 of 7            |
| OpenAI-compatible endpoint   | `openai-conformance.test.ts`   | 7 of 7            |

A provider that fails one scenario fails the suite by that scenario's name; this
was checked by disabling the Claude credential guard, watching exactly
`credential_refused` fail, and restoring the file byte-identical.

## OpenAI-compatible endpoint

Added by the provider registry work. **No live endpoint was called**: every
statement below is what the adapter implements and what the loopback-stub suite
observed, not what a real Ollama, LM Studio or vLLM instance was measured doing.
Under the rule at the top of this file, an unmeasured capability is advertised
as unsupported.

| Capability            | Value              | Basis                                                          |
| --------------------- | ------------------ | -------------------------------------------------------------- |
| `transport`           | `http_completions` | one `POST /chat/completions`, no child process, no stream      |
| `streaming`           | false              | the response is read whole; no SSE parser exists               |
| `session_identity`    | false              | nothing echoes a session id back to the adapter                |
| `exact_resume`        | false              | no seam; a retry is a fresh request with the prior summary     |
| `steering`            | false              | no channel into an in-flight request                           |
| `mid_run_input`       | false              | same                                                           |
| `interrupt`           | true               | the request's `AbortSignal`; observed by the suite             |
| `permission_prompts`  | false              | no tools, so nothing to permit                                 |
| `question_prompts`    | false              | same                                                           |
| `plan_dialogs`        | false              | same                                                           |
| `elicitation`         | false              | same                                                           |
| `usage`               | true               | `usage` on the reply; omitted fields stay null                 |
| `cost`                | false              | no price is known for a local model                            |
| `context_window`      | null               | unmeasured                                                     |
| `structured_activity` | false              | progress records are the adapter's phases, not provider events |
| `access_modes`        | `["read_only"]`    | it has no tools, so it cannot write or run anything            |

The adapter takes no effort flag (`effort_levels: []`): no reasoning-effort
parameter has been observed being honoured over `chat/completions` for these
endpoints, and offering a level that changes nothing would be a false claim. Its
`max_concurrency` is 3, a scheduling budget rather than a measurement.

Detection (`detectEndpointPlatform`) reports the base URL from configuration;
with none configured it reports `source: "not_found"`, which is this adapter's
"not installed". The model list is read only when the engine is pointed at the
endpoint, and is never fetched during detection on its own initiative.

## Fixtures and probes

| Adapter | Deterministic fixtures                                    | Live probe                                            |
| ------- | --------------------------------------------------------- | ----------------------------------------------------- |
| Hermes  | `apps/engine/test/providers/*`, `apps/engine/test/*jsonl` | `apps/engine/test/spikes/hermes-acp/probe.py`         |
| Claude  | `apps/engine/test/providers/claude-*.test.ts`             | `apps/engine/test/spikes/claude-stream-json/probe.py` |

A provider that changes version or capability array invalidates its row until re-probed. Evidence from one version is never extended to another.
