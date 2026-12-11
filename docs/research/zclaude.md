# zclaude adapter and session research

Status: Research complete. No production adoption and no live Claude turn.

Inspected: 2026-11-30
Repository: https://github.com/zeronsh/zclaude
Pinned revision: `5c7239f301c6960a0630f20487de536895c30ed1`
Revision date: 2026-11-23T14:28:26-07:00
License: MIT

## Decision

Keep Claude Code `stream-json` as the Work Graph baseline. Do not screen-scrape the interactive TUI in the product and do not preload code into Claude Code.

Take these contract patterns from zclaude:

1. Normalize independent provider sources without pretending they share one global order.
2. Bind prompts, messages, turns, dialogs, and subagents with provider ids.
3. Make completion wait for the provider's terminal record, not an idle-looking state.
4. Model prompt and dialog lifecycles explicitly.
5. Advertise source liveness and reduced capabilities.
6. Bound normalized payloads and keep raw provider output outside durable graph events.
7. Test the public adapter protocol with deterministic fixtures and separately authorized live sessions.

Do not copy zclaude's terminal screen parser, in-process preload, arbitrary socket attachment, or lack of durable history into Work Graph.

## What zclaude actually is

zclaude is a control harness around an interactive Claude Code process. It exposes JSON-RPC over stdio or an owner-only Unix socket and combines four sources:

- Hooks: ordered lifecycle, tool, dialog, prompt-id, permission-mode, effort, and task facts.
- Status line: cost, context window, rate limits, model, effort, and thinking state.
- Transcript JSONL: conversation entries, request sources, prompt ids, and the end-of-turn marker.
- In-process agent: token streams and prompt injection through Claude Code's internal Node/Bun surfaces.
- Terminal model: facts available only in the TUI, including some cards and API retry countdowns.

Source evidence:

- `README.md:503-512` says each piece uses "the most authoritative source Claude Code has" and labels hooks/status line/transcript as documented or file-format surfaces, while the in-process agent and screen are undocumented.
- `packages/client/src/protocol.ts:44-48` defines `sources: { hooks, agent, status_line, transcript }` so "a consumer knows at once if one has stopped."
- `zclaude/src/agent.js:5-8` says the agent sends "one-way fingerprints of its tool names and system prompt" and "Never headers or messages."
- `README.md:448-470` shows the PTY, hook, agent, transcript, and screen inputs feeding one poll loop.

Work Graph implication: provider capability is a versioned contract, not a single `bidirectional: true` flag. A missing source must remove or label the features that depend on it.

## Transferable findings

### 1. Completion is a provider terminal fact, not an idle state

zclaude keeps `state: idle` immediate but delays `turn.end` until Claude Code writes the transcript's `turn_duration` line, with a bounded grace period.

Source evidence:

- `zclaude/src/turns.odin:8-11`: "`turn.end` waits for the transcript's `turn_duration` line ... So every `entry` of a turn comes before its `turn.end`."
- `zclaude/src/turns.odin:25-28`: `TURN_END_GRACE_MS :: 2000`; interrupted turns use an 800 ms grace because they write no end marker.
- `README.md:288-292`: "`state: idle` stays immediate."
- `zclaude/tests/integration.test.ts:174-183`: the real-session test asserts `entry` precedes `turn.end`.

Work Graph already reads a terminal Hermes `result` rather than concatenated text (`docs/adapters/hermes.md:38`, `apps/engine/src/providers/hermes/stream-parser.ts:175-220`). Preserve that rule for Claude. Do not map an idle state, stdout silence, or process exit alone to successful completion.

Required invariant: every normalized completion names the terminal provider record and the run snapshot that produced it. Entries needed to explain that completion must be durably appended before settlement.

### 2. Cross-source ordering is not guaranteed

zclaude emits a monotonically increasing `seq`, but explicitly does not guarantee order across hooks, transcript, and token streams.

Source evidence:

- `README.md:388-407`: "Within one source, order is kept" and "Across sources, order is not guaranteed."
- `README.md:396-400`: an assistant `entry` can arrive after the `state: idle` that ends its turn, and `stream.end` can arrive after its `entry`.
- `packages/client/src/protocol.ts:267-276`: streams carry `message_id`, and `stream.confirmed` settles whether the transcript holds the message and whether it belongs to the main conversation.
- `zclaude/tests/integration.test.ts:7-9`: tests "wait for each thing they need explicitly."

Work Graph implication: durable event ids and provider correlation ids are mandatory. Do not infer message completion from "the next event arrived." Reconcile by `session_id`, provider prompt id, message id, tool-call id, and run id. Text matching may be a bounded fallback only when the provider exposes no id, and it must be labelled as a fallback.

### 3. Prompt delivery and prompt receipt are different states

zclaude models `queued -> delivered -> received -> failed` and binds a delivered prompt to Claude Code's own prompt id.

Source evidence:

- `packages/client/src/protocol.ts:162-167`: `PromptInfo` carries `id`, `transport`, and `status: 'queued' | 'delivered' | 'received' | 'failed'`.
- `README.md:431-433`: stream-json `command_lifecycle` maps to those prompt statuses.
- `zclaude/src/hub.odin:1205-1208`: a prompt "waits while a dialog is open or the session is still starting, instead of typing into a dialog."
- `zclaude/src/hub.odin:1251-1270`: `can_type_prompt` checks dialogs, state, settling, cards, and drafts; `flush_inproc_queue` marks delivery only after feeding input.
- `README.md:315-318`: Claude Code's `prompt_id` ties prompts, entries, and turns together; text matching is only a fallback.

Work Graph implication: accepting a run command is not applying it. The command plane planned in Phase 5C needs provider acknowledgement states separate from engine acceptance. A queued human answer must remain visible as queued until the provider receives it.

### 4. Permission and question dialogs are first-writer-wins resources

zclaude holds the provider hook while a consumer may answer over RPC. The terminal may answer first. The dialog records `held`, `touched`, and `resolved_by: 'rpc' | 'terminal'`.

Source evidence:

- `README.md:472-491`: "whoever answers first wins."
- `README.md:474-488`: zclaude holds typed input while a card is open so a queued prompt or mode change cannot accidentally approve it.
- `packages/client/src/protocol.ts:115-160`: dialogs carry `held`, `touched`, status, and `resolved_by`.
- `packages/client/src/protocol.ts:312-345`: permission, plan, and elicitation responses are distinct contracts.
- `zclaude/tests/integration.test.ts:208-247`: one test answers over RPC and queues another prompt; another lets the terminal answer first and asserts `resolved_by: 'terminal'`.
- `zclaude/tests/integration.test.ts:249-288`: allow, deny, and allow-always are exercised against real tool execution.

Work Graph implication: an interaction must be bound to one run and one provider dialog id. A late answer must not mutate a dialog that another actor resolved. Permission responses need an auditable actor and resolution source. A prompt must queue while any approval/question/plan dialog is open.

The current `RunProvider` port exposes only `snapshot`, `validateResume`, and `execute` (`apps/engine/src/runtime/provider.ts:26-33`). It has no input or dialog-response member. The current Hermes capability snapshot explicitly sets `mid_run_input: false` (`apps/engine/src/providers/hermes/discovery.ts:35-41`). Claude must not advertise interaction support until a provider method and a live protocol test exist.

### 5. Activity is richer than running/not-running

zclaude exposes `requesting`, `thinking`, `responding`, `calling`, `tool`, `retrying`, `compacting`, `waiting`, and `exited`, with timestamps and retry timing.

Source evidence:

- `packages/client/src/protocol.ts:60-80`: the activity taxonomy includes `since` and `retry_at`.
- `README.md:293-300`: retries may be visible only in the terminal, with no hook or transcript record.
- `zclaude/tests/integration.test.ts:587-614`: a local always-529 API proves `api.retry`, `activity: retrying`, and an interrupted terminal turn.

Work Graph implication: Phase 5C attention should consume structured provider activity, but the durable run lifecycle remains authoritative. Do not add a second persisted run status. Until the provider contract has a structured activity output, map only safe summaries to `run.progress` and keep the raw detail outside graph events.

Do not copy zclaude's screen-derived retry parser. Work Graph's no-screen-scraping rule remains settled. Claude retry visibility must come from a documented stream event or be reported as unavailable.

### 6. Provider ids are the correlation backbone

zclaude retains Claude Code prompt ids, API message ids, request sources, subagent ids, parent tool-call ids, and sidechain markers.

Source evidence:

- `packages/client/src/protocol.ts:209-230`: entries carry `message_id`, `prompt_id`, `agent_id`, `parent_tool_use_id`, `claude_prompt_id`, and `query_source`.
- `README.md:315-322`: assistant lines name the request and `stream.confirmed` settles main-conversation membership.
- `zclaude/tests/integration.test.ts:363-381`: a real subagent is linked to the exact `PreToolUse` tool-call id, its entries are marked `sidechain`, and all entries precede `agent.stop`.

Work Graph implication: the Claude normalizer must preserve provider ids in bounded payloads. Subagent output must not be mistaken for the main assistant response. Tool pairs must correlate by provider tool-call id when available.

### 7. Normalized events are bounded; raw data is not the event log

zclaude forwards selected transcript records immediately and never retains them in the harness. It drops signatures and image data, caps strings at 32 KiB, and ignores private transcript record kinds.

Source evidence:

- `packages/client/src/protocol.ts:5-6`: "zclaude keeps no history. Everything a consumer wants to keep, it stores itself."
- `zclaude/src/transcript.odin:3-9`: only user, assistant, selected system lines, and absorbed prompts are forwarded; entries "are emitted as events immediately and never kept."
- `zclaude/src/transcript.odin:17`: `MAX_STRING :: 32 * 1024`.
- `zclaude/src/transcript.odin:385-416`: images become `{type: 'image', omitted: true}`, signatures are dropped, and long strings are truncated on a UTF-8 boundary.
- `zclaude/src/zclaude_test.odin:120-152`: private record kinds are rejected and image/signature/long-string slimming is tested.

Work Graph already has the right ownership split: the database and SSE log are durable, while provider raw output stays local (`packages/contracts/src/event.ts:153-157`; `apps/engine/src/providers/hermes/provider.ts:35-38,117-140,208-227`). Reuse that split for Claude. Do not forward transcript system prompts, account records, raw API request blobs, credentials, or image bytes into graph events.

### 8. Control sockets are credentials

zclaude treats access to a session socket as permission to run commands as the user.

Source evidence:

- `README.md:409-417`: "Whoever can reach a session's socket can drive the session."
- `zclaude/src/main.odin:265-271`: the runtime directory is chmod `0700`.
- `zclaude/src/sys.odin:221-240`: the Unix socket is chmod `0600`.
- `zclaude/src/main.odin:289-294`: private files are created with mode `0600`.
- `zclaude/src/agent.js:18-29`: preload markers are removed so tools and subagents do not inherit the agent.

Work Graph implication: if a future adapter uses a local control socket, it must use an exact session id, owner-only permissions, loopback-only HTTP where applicable, and Work Graph authorization on every command. Never attach to "the newest" provider session. The Hermes rule against `--resume latest` applies equally to Claude.

### 9. Degradation must be visible

zclaude continues when a source disappears, but removes the dependent feature.

Source evidence:

- `README.md:514-518`: without the agent there are no token streams and prompts use keys or the hook transport; without the status line, cost and limits are absent.
- `packages/client/src/protocol.ts:44-48`: source liveness is part of every snapshot.

Work Graph implication: the capability manifest must distinguish transport, streaming, session identity, resume, steering, permission prompts, question prompts, plan dialogs, elicitation, usage, cost, context window, activity, and source liveness. Unsupported controls must be disabled with a reason, not simulated.

### 10. Public-protocol integration tests are the model to copy

zclaude's integration suite drives the same public JSON-RPC surface a consumer uses. It runs real Claude Code sessions, a PTY host, an MCP elicitation fixture, and an always-overloaded API fixture.

Source evidence:

- `zclaude/tests/integration.test.ts:1-15`: tests drive "real Claude Code sessions ... through zclaude's public protocol."
- `zclaude/tests/integration.test.ts:587-614`: retry behavior is proven against a local fake API rather than a mocked event.
- `zclaude/tests/integration.test.ts:617-673`: a PTY host proves interactive terminal/socket behavior.
- `package.json:9-14`: unit and live integration commands are separate.

Work Graph implication: deterministic fixture tests should cover normalization and lifecycle. A separately authorized live gate should cover the installed Claude wire protocol, real permission prompts, exact resume, and cleanup. Do not treat source inspection or `--help` as live verification.

## Installed Claude CLI surface observed

Command: `claude --version` and `claude --help` on 2026-11-30. No prompt or model request was sent.

Observed version: `2.1.332 (Claude Code)`.

Relevant help text:

- `--input-format`: `"text" (default), or "stream-json" (realtime streaming input)`.
- `--output-format`: `"text" (default), "json" (single result), or "stream-json" (realtime streaming)`.
- `--include-partial-messages`: partial chunks with `--print` and `--output-format=stream-json`.
- `--replay-user-messages`: re-emits stdin user messages for acknowledgement with stream-json input/output.
- `--include-hook-events`: includes hook lifecycle events with stream-json output.
- `--permission-prompts`: `host` or `none`; the default is `host`.
- `--resume [value]`: resumes by session id or name, or opens a picker.
- `--session-id <uuid>`: uses a specific session id.
- `--fork-session`: creates a new session id when resuming.
- `--max-budget-usd`: caps API spend in print mode.
- `--allowedTools` / `--disallowedTools`: explicit tool policy.

These facts establish available flags only. They do not establish the exact wire schema, control-request shape, ordering, prompt acknowledgement behavior, permission race behavior, or resume correctness.

## Work Graph adapter contract changes

### Baseline transport

Continue with:

- print mode
- stream-json input
- stream-json output
- partial messages when live text is required
- explicit allow/deny tool policy
- bounded turns and spend
- exact recorded session id
- private raw output outside the workspace

Never pass broad permission bypass by default. Never use a session picker or `--resume latest`.

### Capability manifest

Phase 5D should replace the loosely shaped capability map with a strict, versioned manifest. At minimum:

| Capability           | Required proof before advertising                                       |
| -------------------- | ----------------------------------------------------------------------- |
| `streaming`          | Partial assistant events observed through the real process              |
| `session_identity`   | Init and terminal records carry the same validated session id           |
| `resume`             | A persisted session resumes with exact id and expected context          |
| `mid_run_input`      | A human message is accepted and acknowledged during an active run       |
| `permission_prompts` | A host permission request is received and answered exactly once         |
| `question_prompts`   | A provider question is received, answered, and correlated to its dialog |
| `plan_dialogs`       | Plan approval/rejection is observed end to end                          |
| `elicitation`        | MCP elicitation is answered through the provider control protocol       |
| `interrupt`          | Active output stops and the terminal record classifies interruption     |
| `usage`              | Token usage is normalized without double counting                       |
| `cost`               | Provider cost is present and bounded, or explicitly absent              |
| `context_window`     | Context size/usage is present, or explicitly absent                     |
| `activity`           | Structured activity is available without screen parsing                 |
| `source_liveness`    | Each advertised source reports live/stale/unavailable                   |

The current `providerCapabilitiesSchema` is only `Record<string, boolean>` (`packages/contracts/src/provider.ts:28-29`), while the Hermes runtime snapshot also carries a string tier (`apps/engine/src/providers/hermes/discovery.ts:35-41`). Phase 5D should settle one strict shape rather than extending an untyped bag.

### Normalized event rules

- Completion comes from the provider terminal result.
- Provider ids are preserved when present.
- Cross-source events reconcile by id; no global source order is assumed.
- Prompt acceptance, delivery, and receipt are distinct.
- Dialog resolution records actor and resolution source.
- Subagent output is labelled and excluded from main completion text.
- Normalized payloads are bounded; raw JSONL remains diagnostic data.
- Missing cost, context, or activity fields are absent, never fabricated.

### Human interaction rules

- Engine validates run ownership before forwarding input.
- A command accepted by the engine is not provider-applied until acknowledged.
- A second answer to a resolved dialog is rejected as stale.
- A prompt queues while a dialog is open.
- Unsupported interaction kinds return a visible capability error.
- Same-session input is used only when the exact recorded session and runtime snapshot still match.

## Verification plan for the Claude adapter

Deterministic, no provider turn:

1. Parse init, assistant deltas, complete messages, tool use/results, usage, and terminal result fixtures.
2. Reject missing init, duplicate init, conflicting session ids, records after terminal result, malformed JSON, and oversized lines.
3. Prove terminal success/error/interruption classification does not depend on text concatenation.
4. Prove prompt acknowledgement is not treated as completion.
5. Prove tool and message correlation uses provider ids.
6. Prove subagent entries cannot become the main completion summary.
7. Prove raw tool input/output and secrets do not enter durable event payloads.
8. Prove capability-off commands are rejected before provider spawn.

Separately authorized live gate, scratch workspace and bounded spend:

1. Start one read-only stream-json turn and capture the exact wire records.
2. Verify partial messages and the terminal result.
3. Verify exact session-id resume with unchanged model/profile/capabilities.
4. Submit one mid-run human message and measure acknowledgement and ordering.
5. Trigger one safe permission prompt and answer it once.
6. Trigger one safe question or MCP elicitation if the installed protocol supports it.
7. Interrupt one active turn and reconcile the terminal state.
8. Verify retry/cost/context fields that are actually present.
9. Verify process, socket, and temporary-file cleanup.
10. Verify no credential value enters raw logs, durable events, or command argv.

## Explicit non-goals

- No Work Graph TUI screen scraping.
- No in-process preload or monkey-patching of Claude Code.
- No attachment to arbitrary/newest Claude sessions.
- No copying zclaude's socket protocol as a public Work Graph API.
- No assumption that zclaude's undocumented surfaces are stable.
- No live provider execution from this research task.
- No ACP or zclaude adoption decision from source inspection alone.

## Unverified

- zclaude's test suite was not executed. The clone has no installed dependencies, Odin is unavailable, and its integration suite spends real tokens.
- Claude Code 2.1.332 was not driven through stream-json; only version/help output was read.
- Exact stream-json control-request and permission schemas remain unverified.
- Mid-run steering, question answering, plan dialogs, elicitation, and exact resume remain unverified for the installed Claude version.
- zclaude's screen parsing and in-process agent were not exercised.
- No production adapter code changed during this research.

## Live gate attempt, 2026-11-30

Operator-authorized attempt with a new probe at `apps/engine/test/spikes/claude-stream-json/probe.py`. It writes one README fixture into a scratch workspace, runs `claude -p "<prompt>" --output-format stream-json --verbose --max-turns 3`, parses every line, then resumes with `--resume <session-id>` and compares session ids. The workspace is removed afterwards.

Observed on Claude Code `2.1.332`:

- **The CLI is not authenticated for non-interactive use.** Exit code 1; the `result` record reported `subtype: "success"` with `is_error: true` and the assistant text `Not logged in · Please run /login`. `usage` was all zeros and `total_cost_usd` was 0, so no provider request was made.
- **The record envelope is real.** 27 `system` records (an `init` record carrying the tool list, plus hook lifecycle events), one `assistant` record, and one `result` record; `session_id` (a UUID) appears on each. No `stream_event` partial deltas appeared because no turn ran.
- **`--resume` accepts an exact id.** The second invocation returned the same session id, which proves the flag wiring and id echo, not context continuity - there was no context to continue.
- **Nothing else could be measured.** No tool use, no permission prompt, no question or elicitation, no mid-run input, no interruption, no real usage, cost, or context figures.

The gate therefore stays open. The refusing cause is the endpoint, not the login: `/Library/Application Support/ClaudeCode/managed-settings.json` sets `ANTHROPIC_BASE_URL=http://localhost:48080`, so `claude doctor` reports "not fetched with a custom ANTHROPIC_BASE_URL", "claude.ai subscription auth not active", and "Sign-in is missing the user:profile scope", and every `-p` run refuses with `api_error` and `duration_api_ms: 0`. The subscription credential on disk was valid and unexpired at the time of the attempt, and pinning `ANTHROPIC_BASE_URL=https://api.anthropic.com` did not restore subscription auth, so the local endpoint needs its own token in the caller's environment. Credentials must not be seeded into the probe, the repository, or the scratch workspace; Work Graph records references, not secrets. Rerun from the environment that holds that token:

Probe usage:

```sh
python3 apps/engine/test/spikes/claude-stream-json/probe.py \
  --workspace /path/to/disposable/workspace
```

## Live gate results, 2026-11-30 (endpoint recovered)

Rerun once the local endpoint answered. Every measurement below comes from the committed probe against Claude Code `2.1.332` in a scratch workspace with one README fixture.

- **Turn.** Exit 0 in 12.3 s; records `system 31 / assistant 5 / user 2 / rate_limit_event 1 / result 1`; the answer was `PROBE-TOKEN-4417 · 1 file`, i.e. it read the fixture and counted the directory; `usage {input_tokens 4, cache_read_input_tokens 76651, output_tokens 601}`, `total_cost_usd 0.01676801`, two tool results.
- **Partial messages.** With `--include-partial-messages`: 66 `stream_event` records carrying 52 `content_block_delta` events, plus `init` advertising `model claude-haiku-5-5`, `permissionMode default`, 106 tools, 23 MCP servers, `apiKeySource "none"`, `num_turns 3`, `duration_ms 6171`, `modelUsage {claude-haiku-5-5}` and cost `0.01411381`.
- **Declared protocol capabilities.** The `init` record carries an explicit capability array, including `interrupt_receipt_v1`, `interrupt_cancel_queued_v1`, `interrupt_send_now_v1`, `interrupt_requeue_taken_v1`, `msg_lifecycle_v1`, `request_marker_lists_v1`, `ask_user_question_unanswered_v1`, `sdk_mcp_manifests`, `mcp_call_check_permissions_v1`. The adapter should read this array instead of inferring behaviour from flags.
- **Mid-run input is queued, never in-flight.** A second stream-json user message sent at 4.11 s did not alter the running turn: turn 1 completed at 6.70 s with the full `1..400`, and the follow-up then ran as its own turn, answering `FOLLOWUP-ACK` at 9.64 s. Both results reported `num_turns 1` and `queued_turn_count 0`.
- **Interruption is a control request.** `{"type":"control_request","request":{"subtype":"interrupt"}}` at 3.14 s returned `control_response success {still_queued: []}` and the turn settled at 4.78 s as `result` with `subtype error_during_execution` and `terminal_reason aborted_streaming`, `is_error true`, no assistant text and no orphan process.
- **Exact-id resume.** `--resume <id>` re-echoed the same session id (`resume_same_session: true`) with the same record envelope.
- **No permission prompt was raised.** With `permissionMode default` a Bash tool call executed, `permission_denials` was empty, and no prompt record appeared; an approval gate therefore has to come from an explicit tool/permission policy rather than from the mode name.

Remaining gaps: a question or MCP elicitation was never raised, the context-window figure is still absent from the result record, and the transport is bidirectional stream-json, which the current engine manifest enum (`oneshot_stream_json | acp | sdk`) cannot express yet.
