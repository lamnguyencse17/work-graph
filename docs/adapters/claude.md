# Work Graph - Claude Code Adapter

## Position

Claude Code is the second adapter. It proves that the Work Graph runtime contract is provider-independent.

Use Claude Code's stream-json protocol. Do not screen-scrape the interactive TUI for the product implementation. Do not preload code into Claude Code or monkey-patch its internals.

The adapter contract is informed by `docs/research/zclaude.md`. zclaude is a reference for session semantics, not a production dependency or an adoption decision.

## Observed CLI surface

On 2026-11-30, the installed Claude Code reported version `2.1.332`. Its help text exposes:

- print mode
- stream-json input and output
- partial message chunks
- user-message replay for acknowledgement
- hook lifecycle events in stream-json output
- host or automatic-deny permission prompts
- exact session-id resume and explicit session ids
- model, effort, tool allow/deny, MCP, and spend controls

This proves flag availability only. It does not prove the wire schema, control requests, event ordering, permission behavior, or resume correctness. Those require deterministic fixtures and a separately authorized live gate.

The adapter probes the installed CLI at construction rather than trusting a constant: `--version` names the version and `--help` carries the flags, and a help text that has lost a required flag fails the factory before a run exists. The probe runs once per engine process, and only for a Claude run. The installed build was `2.1.333` when the probe was written; a version is recorded on every run snapshot, so an upgrade invalidates resume compatibility until the surface is re-read.

## Process contract

The adapter starts Claude Code in the assigned workspace with:

- print mode
- stream-json input
- stream-json output
- partial message events when needed for live text
- explicit tool allowlist and denylist
- bounded turns and spend
- a recorded session id
- a declared capability snapshot

Exact flags and record schemas are verified against the installed Claude Code version during implementation. A version or capability change invalidates resume compatibility until re-probed.

Never use a session picker, `--continue`, or `--resume latest`. Resume only the exact recorded session id, with the same model, provider, permission policy, and capability snapshot.

## Capability contract

Do not advertise one broad `bidirectional` capability. The run snapshot must declare each independent capability:

- transport and protocol version
- streaming
- session identity
- exact resume
- continuation fallback
- mid-run input
- interrupt
- permission prompts
- question prompts
- plan dialogs
- MCP elicitation
- usage
- cost
- context window
- structured activity
- source liveness

A capability is true only after its contract is implemented and tested. Unsupported controls are disabled with a visible reason. Missing cost, context, or activity data is absent, never fabricated.

## Event mapping

| Claude Code stream event     | Work Graph event                                                         |
| ---------------------------- | ------------------------------------------------------------------------ |
| system init                  | session control output; `run.started` remains engine-owned               |
| assistant text delta         | `assistant.message.delta`                                                |
| assistant message complete   | `assistant.message.completed`                                            |
| tool use                     | `tool.started` with provider `tool_call_id` when present                 |
| tool result                  | `tool.finished` with the same provider id when present                   |
| user-message acknowledgement | prompt progress only; never completion                                   |
| hook lifecycle event         | bounded `run.progress` when useful; raw hook data stays diagnostic       |
| API retry event              | bounded `run.progress`; no screen-derived retry parsing                  |
| usage                        | `usage.recorded`                                                         |
| cost/context                 | bounded `run.progress` or future typed contract; absent when unavailable |
| permission denial            | `tool.finished` with denied status plus interaction evidence             |
| result success               | completion control output, then `run.completed`                          |
| result error                 | `run.failed` with provider classification                                |
| interruption                 | `run.cancelled` only after the provider terminal record confirms it      |

The adapter reads the terminal result object, not concatenated text, to determine completion.

## Ordering and completion

Claude sources may arrive independently. Do not assume hooks, transcript records, token streams, and terminal results share one global order.

Required rules:

- Preserve provider ids: session id, prompt id, message id, tool-call id, dialog id, subagent id, and parent tool-call id.
- Correlate records by id. Text matching is a bounded, labelled fallback only when the provider exposes no id.
- `state: idle`, stdout silence, and process exit are not successful completion.
- Completion names the terminal provider record and the run snapshot that produced it.
- Entries needed to explain completion are durably appended before settlement.
- Subagent output is labelled and cannot become the main completion summary.

These rules follow zclaude's observed distinction between immediate idle state and a `turn.end` that waits for the transcript's end marker (`docs/research/zclaude.md`, Finding 1).

## Prompt lifecycle

Engine acceptance, provider delivery, and provider receipt are different facts.

The adapter must preserve:

- `queued`: accepted by the engine or provider but not delivered
- `delivered`: sent to the provider process
- `received`: acknowledged by the provider for the intended session/prompt
- `failed`: rejected or lost with a bounded reason

A human answer remains queued while a permission, question, plan, or elicitation dialog is open. A second answer to an already resolved dialog is stale and must be rejected.

## Session continuity

- Persist the exact provider session id on the run.
- Persist Claude version, model, provider, permission policy, and capabilities on the run.
- Keep the same workspace.
- Send human input through stream-json only when the active run advertises and implements mid-run input.
- Resume the same session only when the exact id and runtime snapshot match.
- If a new process is required, record a continuation link and bounded handoff packet.
- A forked session is a new identity and must be recorded as such.
- Retry may keep the model, select another Claude model, or switch platform through the engine.

## Tool permissions

Each executor profile defines:

- allowed tools
- denied tools
- permission mode
- network scope
- writable roots
- approval-required commands

Do not use broad permission bypass as the default. High-risk writes require Work Graph approval.

Permission prompts are capability-gated. The engine validates interaction binding and run ownership before forwarding a response. A response is applied at most once and records whether the engine, provider, or another actor resolved it.

## Human interaction

Claude's stream-json surface may support some combination of:

- steering messages
- answers to questions
- approval responses
- cancellation

Support is version- and protocol-dependent. The adapter must not claim all four merely because stdin is writable.

Each interaction kind needs its own live proof:

- mid-run steering acknowledgement
- permission request/response
- question prompt/response
- plan approval/rejection
- MCP elicitation
- interruption and terminal reconciliation

Until that proof exists, the UI shows the capability as unavailable and uses the explicit continuation fallback.

## Human interaction contracts

The manifest is derived from the probed CLI. One dialog is claimed — permission prompts, on the measured MCP prompt tool — and the other three are not, so a question, plan, or elicitation ask that arrives is still reported as bounded activity rather than an interaction: an interaction would put a prompt in front of a human whose answer nothing could deliver. A permission ask is now an interaction, and the adapter starts one prompt channel per run to receive it and deliver the verdict. The engine contract applies unchanged:

- **Ingestion.** One interaction per provider request id. A dialog the manifest did not advertise is refused, not read optimistically.
- **Resolution.** First answer wins; a second is `COMMAND_INTERACTION_MISMATCH`; a malformed answer is refused before the provider sees it.
- **Reviewer.** A completed worker run earns a separate review run. A reviewer that duplicates the executor's profile or platform and model is refused with `run.review_refused`.
- **Continuation.** An answer that arrives after the run ended continues the work in a new run carrying `continuation_of` and a `run.continued` event marked `late_answer: true`. Nothing is delivered into a session that no longer exists, and a run continues at most once.

What a live gate must prove before Claude advertises a dialog is listed under Verification status; the engine side is already proven against a deterministic fake provider, which is why the capability, not the mechanism, is what remains.

## Raw output and security

- Store raw JSONL locally for diagnostics with private file and directory modes.
- Keep raw output outside task workspaces and outside durable graph event payloads.
- Normalize and bound events before persistence and UI delivery.
- Never render raw JSONL as trusted HTML.
- Never forward transcript system prompts, account records, raw API request blobs, credentials, or image bytes into graph events.
- Strip Work Graph control variables and credential values from child argv and durable records.
- Use existing Claude authentication; Work Graph stores references, not credentials.
- If a future control socket is used, treat it as a credential: exact session id, owner-only permissions, loopback-only HTTP, and authorization on every command.

zclaude's 32 KiB string cap, image omission, signature removal, and private socket modes are useful reference points (`docs/research/zclaude.md`, Findings 7-8). Work Graph's existing Hermes limits remain the repository convention until a shared provider-payload contract is introduced.

## Implementation map

| Surface                 | File                                                             |
| ----------------------- | ---------------------------------------------------------------- |
| Capability probe        | `apps/engine/src/providers/claude/discovery.ts`                  |
| Stream-json reduction   | `apps/engine/src/providers/claude/normalize.ts`                  |
| Process provider        | `apps/engine/src/providers/claude/provider.ts`                   |
| Child environment       | `apps/engine/src/providers/claude/environment.ts`                |
| Factory and composition | `apps/engine/src/providers/claude/factory.ts`, `src/server.ts`   |
| Shared child plumbing   | `apps/engine/src/providers/shared/process.ts`, `shared/brief.ts` |

Enable it with `WORK_GRAPH_CLAUDE_ENABLED=1`; `WORK_GRAPH_CLAUDE_BINARY` names the executable, and `WORK_GRAPH_CLAUDE_MAX_TURNS`, `WORK_GRAPH_CLAUDE_RUN_BUDGET_SECONDS`, and `WORK_GRAPH_CLAUDE_MAX_BUDGET_USD` bound a run. Boot refuses a value the provider would refuse, and names the variable it rejected. A run whose platform has no configured adapter fails as executor unavailable rather than borrowing the other one.

## Verification status

The live gate ran on 2026-11-30 with `apps/engine/test/spikes/claude-stream-json/probe.py` against Claude Code `2.1.332` and measured:

- a real turn (exit 0, 12.3 s, `usage {input 4, cache_read 76651, output 601}`, cost `0.01676801`, two tool results);
- partial streaming with `--include-partial-messages` (66 `stream_event` records, 52 `content_block_delta` events);
- an `init` record carrying `model`, `permissionMode`, 106 tools, 23 MCP servers, and a declared capability array (`interrupt_receipt_v1`, `msg_lifecycle_v1`, `ask_user_question_unanswered_v1`, `mcp_call_check_permissions_v1`, ...);
- mid-run input as a **queued follow-up turn**: a message sent at 4.11 s did not alter the running turn, which finished at 6.70 s, and the follow-up answered at 9.64 s as its own turn;
- interruption through a `control_request` interrupt: acknowledged at 3.14 s, turn settled `aborted_streaming` at 4.78 s with `is_error true` and no orphan;
- exact-id resume echoing the same session id.

Two earlier attempts in the same session were refused before any API call because machine-wide managed settings pin `ANTHROPIC_BASE_URL=http://localhost:48080`; the first successful run came once that endpoint answered. A `-p` run must therefore inherit the environment that holds that endpoint's token — the adapter never copies or stores it.

Still unmeasured: a question or MCP elicitation was never raised; the context-window value is absent from the result record; and no permission prompt appeared even for a Bash call under `permissionMode default` (`permission_denials` empty), so approval must be configured explicitly. The transport is bidirectional stream-json, which the engine's current manifest enum cannot yet express.

On 2026-12-07 (version 2.1.334, model `claude-haiku-4-5-20251001`) `apps/engine/scripts/live-dialog-gate.ts` measured both prompt targets directly: with `--permission-prompts host --permission-mode manual`, a Bash call withheld from `--allowedTools` ran and no `can_use_tool` record arrived; with `--permission-prompts none --permission-mode dontAsk` the same call also ran; `--disallowedTools Bash` was what refused it, and the turn settled with "Bash is disabled in this session". A print-mode run therefore does not consult the prompt channel unless a host answers it (`--permission-prompt-tool`, i.e. an MCP server, or the SDK host). That measurement is why the capability was false at that version, with the grant's deny list as the enforcement and neither prompt flag in the adapter's argv.

On 2026-12-08 (version 2.1.339) the host that does answer was measured, and the adapter now hosts it. `apps/engine/test/spikes/claude-dialog-transport/probe.py` ran four bounded turns in the configuration this adapter uses (`-p --input-format stream-json --output-format stream-json`, stdin held open, `--permission-mode manual`): with `--permission-prompts host --permission-prompt-tool mcp__wg-spike__ask_permission --mcp-config <stdio server> --strict-mcp-config`, a Bash call reached the MCP tool with `{tool_name, input, tool_use_id}` and the tool's text result decided the turn — `{"behavior":"allow"}` ran the command, `{"behavior":"deny","message":…}` refused it with `permission_denials` recorded; no `control_request` appeared in any run, so a `control_response` cannot answer an ask in print mode. Full evidence: `docs/research/spike-permission-prompt-tool.md`. `apps/engine/src/providers/claude/prompt-channel.ts` is that transport: a per-run stdio MCP server (`ask_permission`, one ask at a time, owner-only unix socket, removed at settlement) whose verdict is the tool result, wired into `provider.ts` behind the `permission_prompts` capability. The gate's `host` mode then ran that channel against the installed CLI and passed (`interactions: 1 (answered toolu_01XaqJeiDnfEidMA6tt6U8Nu)`, `answer: wg-dialog-probe`, second answer refused), with `none` mode still refusing through the deny list. Two conditions came out of it: the prompt flags need `--permission-mode manual` (the default mode lets a call outside the allow list run and never consults the tool), and only an operation the CLI actually treats as approval-worthy raises an ask — a bare `echo` is auto-approved, a write into the workspace is not. `permission_prompts` is now true: the gate's third mode, `unanswered`, cancelled a run while its ask was open and printed `interrupted: true`, `late answer: provider_run_not_live`, with the command never run — the plan's "expires with the run" measured rather than argued. `question_prompts`, `plan_dialogs`, and `elicitation` stay false.

The measured row for this adapter is `docs/adapters/conformance.md`; `apps/engine/test/providers/capability-conformance.test.ts` refuses a manifest that claims a capability without a seam.

On 2026-12-08 the product path around the transport was measured too. `apps/engine/scripts/live-engine-dialog.ts` starts a run through `POST /api/nodes/:id/runs` on a real engine, reads `interaction.requested` off `GET /api/events`, answers it with `POST /api/runs/:id/commands` (`kind: "answer"`), and waits for `run.completed`, then reads the file the answered command wrote:

```
interaction.requested -> POST answer 201 -> run.command.applied -> tool.finished -> run.completed
the command wrote its file: true
PASS: the ask crossed SSE, the answer crossed HTTP, and the answered command ran.
```

The last seam — a browser click reaching a live child — is measured too. `apps/web/e2e/live-approval.spec.ts` runs under its own config (`pnpm live:dialog`, because a run costs a turn): the seed leaves a ready node and no run, so the inspector's Run button starts a real CLI turn; the panel carries the CLI's own command, Approve is clicked, the verdict crosses the prompt channel to the child, the run completes, and `wg-live-ui.txt` is on disk in the run's workspace. It passes in 10.4 s.

Two more defects surfaced only there, both fixed. `interaction.requested` was missing from the web client's board-state events (`apps/web/src/lib/board-stream.ts`), so a dialog the engine had already recorded stayed invisible until an unrelated run event — the panel appeared only after a manual refresh and the attention inbox kept reporting nothing to answer. And the brief listed only granted tools, so a model told it had `Read` answered without acting and never raised the ask it was entitled to; `brief.ts` now takes `approvalTools` and renders them as "usable, and each call asks the operator for approval", with `grant.ask` passed from the factory.

Making it pass fixed two product defects. `POST /api/runs/:id/commands` refused every kind with `COMMAND_UNSUPPORTED` when `mid_run_input` was false, which would have refused the answer that unblocks a print-mode Claude run — steering is mid-run input, an answer is a dialog resolution, so only `steer` is gated on that capability now. And `deliverOnce` reported `command_delivery_timeout` from the losing branch of its race, so every successful delivery logged a timeout seconds later; the branch now reports only when it wins. Both carry a regression case (`apps/engine/test/http/server.test.ts`, `apps/engine/test/runtime-supervisor.test.ts`).

Deterministic verification must cover:

1. Init, deltas, complete messages, tool use/results, usage, and terminal result fixtures.
2. Missing/duplicate init, conflicting session ids, malformed JSON, post-terminal records, and oversized lines.
3. Terminal success/error/interruption classification without text concatenation.
4. Prompt acknowledgement not treated as completion.
5. Provider-id correlation for messages, tools, prompts, dialogs, and subagents.
6. Raw tool payloads and secrets excluded from durable events.
7. Capability-off commands rejected before provider spawn.

A live dialog gate must additionally prove, per dialog kind: the request and response records carry a provider id that survives restart; exactly one answer is applied to the same session; a second answer is refused as stale rather than delivered; the run's status returns to a live state only after the provider acknowledges; and an unanswered dialog at terminal settlement expires with the run instead of lingering as answerable against a dead session.

1. One bounded read-only stream-json turn in a scratch workspace.
2. Partial assistant events and the terminal result.
3. Exact session-id resume with unchanged runtime snapshot.
4. One mid-run human message and its acknowledgement.
5. One safe permission prompt answered exactly once.
6. One safe question or MCP elicitation when supported.
7. One interrupted active turn and terminal reconciliation.
8. Usage, cost, context, and retry fields actually present.
9. Process, socket, and temporary-file cleanup.
10. No credential values in raw logs, durable events, or argv.
11. Retry with a different Claude model and a new run snapshot.
12. Platform-switch retry preserving graph, artifacts, and interactions.

No screen-scraping fallback is permitted in Work Graph.
