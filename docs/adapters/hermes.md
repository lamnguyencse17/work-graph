# Work Graph - Hermes Adapter

## Position

Hermes is the first-class adapter and the reference implementation for the common provider contract.

The adapter uses supported Hermes surfaces. It does not read or write Hermes Kanban SQLite files and does not require changes to Hermes.

## Responsibilities

- Discover local Hermes profiles.
- Resolve profile model, tools, skills, and workspace policy.
- Start or attach to Hermes execution.
- Normalize Hermes activity into Work Graph events.
- Preserve Hermes session identity when exposed.
- Support interruption, resume, and continuation according to observed capability.
- Keep Hermes-specific details inside the adapter.

## Integration tiers

### Tier 1 - Gateway event stream

Preferred when the local Hermes gateway exposes a supported session or prompt event stream.

The adapter:

- submits a run to the selected profile
- subscribes to normalized gateway events
- maps progress, messages, tool calls, errors, and terminal results
- retains the provider session id
- sends steering only if the public surface supports it

### Tier 2 - CLI one-shot with streamed output

Fallback when no supported gateway stream is available.

The adapter:

- starts a bounded Hermes one-shot run in the assigned workspace
- captures streamed stdout/stderr
- parses only documented stable markers
- records raw output
- classifies terminal exit
- uses a continuation run when same-session input is unavailable

The UI must label reduced capabilities rather than simulating interactivity.

### Implemented Tier 2 surface

The current implementation targets the Hermes v0.23.4 CLI surface. Discovery uses only `--version`, `profile list`, `chat --help`, and profile-scoped `config get model.default` / `model.provider`; it never reads `.env`, `auth.json`, or credential values. Missing profiles, models, required flags, or an unparseable version fail closed as `EXECUTOR_UNAVAILABLE`.

Execution uses argv, not a shell command:

    hermes --profile <profile> chat --oneshot
      --query-file <brief.txt> --format stream-json
      --model <model> --provider <provider>
      --toolsets <toolsets> --max-turns <n> --run-budget <seconds>
      --source tool --in <workspace>

The adapter removes `LOCAL_TOKEN`, every `WORK_GRAPH_*` key, `HERMES_YOLO_MODE`, and `HERMES_ACCEPT_HOOKS` from the child environment. It never emits `--api-key`, `--yolo`, or `--accept-hooks`.

Hermes execution is disabled unless `WORK_GRAPH_HERMES_ENABLED=1`.

| Variable                               | Default                     | Purpose                                            |
| -------------------------------------- | --------------------------- | -------------------------------------------------- |
| `WORK_GRAPH_HERMES_BINARY`             | `hermes`                    | Executable used for discovery and runs             |
| `WORK_GRAPH_HERMES_PROFILE`            | `default`                   | Hermes profile name                                |
| `WORK_GRAPH_HERMES_TOOLSETS`           | `file,web,browser,skills`   | The ceiling: toolsets the profile may narrow to    |
| `WORK_GRAPH_HERMES_MAX_TURNS`          | `10`                        | Positive per-run turn cap                          |
| `WORK_GRAPH_HERMES_RUN_BUDGET_SECONDS` | `300`                       | Positive wall-clock cap, at most 2,147,483 seconds |
| `WORK_GRAPH_HERMES_RAW_ROOT`           | `<data-root>/provider-runs` | Local raw-output root outside run workspaces       |

Raw files live at `<raw-root>/<run-id>/brief.txt` and `stream.jsonl`, with private file/directory modes. The compiled brief is capped at 1 MiB before allocation of the raw file; the transcript is capped at 8 MiB; stdout lines are capped at 64 KiB, while stderr is drained and counted only up to 64 KiB. Existing files and planted symlinks are rejected rather than followed.

`--in` scopes Hermes session lookup and working directory; it is not an operating-system sandbox.

`--toolsets` is derived from the run's executor profile inside the operator's ceiling (`WORK_GRAPH_HERMES_TOOLSETS`). Hermes exposes groups rather than per-tool flags, so the derivation takes the narrowest argv that carries the grant: `file` for file tools, `web` for network tools, `browser` for browser automation, `skills` for skill listing and viewing, `terminal` for command tools, `delegation` for spawning tools, `todo` for planning tools. Two consequences are stated rather than hidden:

- a group is wider than a per-tool grant — a profile allowing only `Read` gets `file`, which also carries writes. The profile's denial still reaches the brief, which withholds `Write`; the group is the CLI's granularity, not the profile's.
- a profile that needs a group the engine was not started with is refused with `invalid_provider_configuration` naming the group, because running with the ceiling alone would leave a granted capability unreachable. A missing `todo` is not a refusal: planning tools reach nothing.

A run's lane adds its own grant. `allow_browser` on the column makes `browser` reachable even where the profile grants no network, and `allow_skills` makes `skills` reachable even where the profile withholds spawn tools; `false` on either withholds the group the profile would have offered, and the profile's own `denied_tools` still wins. `allowed_skills` becomes `--skills <names>` — the CLI's preload list — resolved against the engine's skill crawl so a name this install does not have for Hermes is left out rather than handed to the CLI; the list is only sent when the run starts its own session, because a resumed session keeps the policy it was launched under. The compiled brief names the preloaded skills beside the allowed tools.

The run's executor profile does reach the child in the two places the engine controls. The grant is resolved from that profile's `tool_permissions` — allowed and denied tools, filesystem scope, network access, with a denial of the bare tool covering its parameterised forms — and the compiled brief carries the resulting allow list, the deny list, and each withheld tool with its reason. A profile that allows `Read`, denies `Bash`, or grants no network therefore produces a brief that states exactly that instead of repeating the toolset string. Command tools are judged by scope and network only: Hermes answers approval prompts inside the operator's own profile, and the engine has no approval path of its own to gate on.

Live enablement therefore requires an operator-approved Hermes profile, and a ceiling that covers the groups the board's profiles need; profiles that name tools no group carries (MCP `mcp__server__tool` names, for example) have that part of their grant reported in the brief only, because the CLI is given no such tool.

### Tier 3 - Checkpoint and resume

Used when Hermes can resume a session but cannot accept mid-run input.

The engine:

- checkpoints durable state
- waits for the human response
- resumes the same Hermes session when possible
- otherwise creates a continuation run with a handoff packet

## Profile mapping

A Work Graph executor profile contains:

- Hermes profile name
- model selection
- provider override, if any
- toolset selection
- preloaded skills
- approval mode
- workspace policy
- turn and runtime limits
- capability tier

Profile credentials remain in Hermes. Work Graph stores only the profile reference.

## Event mapping

| Hermes activity                | Work Graph event                                                         |
| ------------------------------ | ------------------------------------------------------------------------ |
| Run accepted                   | run.queued, then run.started after activation                            |
| `system/init.session_id`       | session control output; persisted, never emitted                         |
| Assistant `text`               | assistant.message.delta                                                  |
| `result.replay_gap = true`     | assistant.message.completed plus run.progress                            |
| `tool_use`                     | tool.started with optional `tool_call_id`                                |
| `tool_result`                  | tool.finished with optional `tool_call_id`; run.progress when `is_error` |
| File change observed by Hermes | not emitted by the Tier 2 CLI protocol                                   |
| `result.tokens`                | usage.recorded                                                           |
| Clean terminal `result`        | completion control output, then run.completed with `result.text` summary |
| Provider or process failure    | run.failed                                                               |
| User cancellation              | run.cancelled                                                            |

The parser requires exactly one valid `system/init` before any other record, requires a terminal `result`, and rejects conflicting init/result session ids. Session ids are bounded to 128 characters, start with a letter or digit, then use only letters, digits, `_`, and `-`, and pass credential validation before persistence or use in argv. Completion summaries are bounded to 8,192 characters and 16 KiB of UTF-8 text.

Tool input/output and terminal text duplication stay in the raw stream. Normal `result.text` becomes the completion summary; it is not emitted again as assistant content.

Deterministic mapping is verified with a fake executable through the real Fastify/SSE path. A live Hermes session remains required before the adapter is considered live-verified. Every activated run records immutable `provider_version`, `provider_profile`, `provider_name`, and `provider_capabilities` alongside its platform/model snapshot. The capability keys are `tier: "tier2_stream_json"`, `streaming`, `session_identity`, `resume`, `mid_run_input: false`, and `usage`. Any later profile, provider, version, or capability change makes the pinned session unreusable: the engine clears the inherited identity and the next manual rerun starts fresh.

## Worker context

Each Hermes run receives:

- assigned node id
- compiled workflow brief
- scoped graph context
- workspace path
- artifact destination
- interaction instructions
- transition proposal schema
- prohibited actions

Hermes should not receive Work Graph's database path or unrestricted graph mutation tools.

## Orchestrator context

Hermes orchestrator runs receive:

- board goal
- current graph snapshot
- delegated node/edge creation scope
- executor roster
- workflow policy summary
- approval boundaries

The orchestrator is not given implementation tools by default.

## Steering and questions

The engine contract is shipped and provider-independent; the adapter's side of it is not. What the engine now does, for every adapter:

- **Ingestion.** A provider dialog becomes one `interaction` keyed on the adapter's own request id, so a resent dialog is the same row rather than a second one. The run enters `waiting_input` or `waiting_approval` only if the manifest advertised the capability the dialog needs.
- **Resolution.** The first answer wins. A second answer to a resolved dialog is refused as `COMMAND_INTERACTION_MISMATCH`, and a malformed answer is refused as `COMMAND_ANSWER_INVALID` before it reaches the provider, so no half-answered dialog exists on the provider side.
- **Reviewer.** A completed worker run creates a separate review run naming the run it reviews. A reviewer that resolves to the executor's own profile or to the same platform and model is refused with a visible `run.review_refused` event rather than silently skipped.
- **Continuation.** An answer that arrives after its run ended continues the work in a new run: the same node, the copied runtime snapshot, `continuation_of` naming the run that asked, and `run.continued` carrying the answer with `late_answer: true`. A run continues at most once, and a chain stops at its bound with `COMMAND_CONTINUATION_LIMIT`.

What the Hermes adapter itself does today:

Tier 2 stream-json declares `question_prompts: false` and `permission_prompts: false`, and the capability-conformance test fails if the manifest claims a capability without a seam. So no shipped Hermes transport advertises a dialog: a provider that asks a question over a transport that did not advertise one is refused rather than half-read, and the human's answer arrives as a continuation instead.

The adapter must send an answer to the same recorded session only when it advertises and implements the dialog capability. Until it does, the answer is recorded in the interaction log and the work continues in a new run, which is the fallback below.

Fallback flow, as implemented:

1. The answer is stored against the interaction it belongs to; the ended run's row is never rewritten.
2. The engine starts a continuation run with the ended run's snapshot and no session of its own, so nothing is delivered into a dead provider process.
3. `run.continued` records the answer, its author, and the fact that it was late.

Tier 2 has no mid-run input. A failed manual rerun carries the recorded session only when the prior run failed, a session is present, and platform, model, and Work Graph executor profile are unchanged. Provider session and runtime snapshot writes are compare-and-set: the first identity wins and conflicting writes fail closed. Hermes profile/provider mismatch fails as `provider_session_mismatch`; the engine clears that run's inherited provider identity under the current lease so the next manual rerun starts fresh. The adapter never uses `--resume latest`.

## Safety

- Use existing Hermes profile authentication.
- Do not copy credentials into Work Graph.
- Set the child working directory and session scope with `--in`; do not describe this as an OS sandbox. Live runs require an operator-approved Hermes profile/toolset policy for file, terminal, and network access.
- Keep Hermes Kanban, messaging, and delegation tools out of worker runs unless explicitly required.
- Never treat Hermes environment variables as proof of Work Graph run ownership.
- Retry cannot bypass Work Graph approval, reviewer separation, or workspace policy.
- Record the Hermes version, profile name, provider name, model, and capability tier used by each run.

## Verification status

Deterministic Phase 4 verification is complete: fixture-based discovery, pure JSONL normalization, fake-process lifecycle/abort/error tests, lease-owned session and runtime-snapshot persistence, and a real Fastify/SSE run using the fake Hermes executable.

**One live turn has been run** (`pnpm live:providers`, 2026-12-02) against the installed CLI on
`deepseek-v4.1-flash`: five `assistant.message.delta` records spelling `LIVE GATE OK`, a `session`
record, 12,398 tokens of `usage.recorded`, and a `completion` whose summary is the same text. Two
facts that only the live run establishes:

- the installed CLI streams text as deltas and emits **no** `assistant.message.completed`, so the
  adapter's completed-message path is unexercised against this version;
- the run's toolsets came from the profile (`file`, derived), which is what proves the derivation
  reaches argv rather than stopping at the brief.

The Hermes **ACP** transport was live-verified on 2026-11-30 against the connected home (a real turn, a tool call, usage on the reply, exact-id resume, cancellation with no orphan), while the Tier 2 stream-json adapter itself still awaits its live gate. Both rows are recorded in `docs/adapters/conformance.md`, and `apps/engine/test/providers/capability-conformance.test.ts` fails if the manifest claims a capability without a seam.

The live verification plan remains gated on explicit operator authorization:

1. Discover a test Hermes profile without reading credentials.
2. Start a bounded read-only task in a scratch workspace.
3. Observe live assistant and tool events.
4. Verify terminal classification.
5. Interrupt and reconcile the run.
6. Resume or continue with preserved context.
7. Submit a human answer and verify it reaches the worker.
8. Verify no Hermes Kanban database file is opened for writing.
9. Select a different Hermes model for a retry and verify the run records the new model.
10. Verify an unsupported retry is disabled with a visible reason.
