# Spike: does an SDK / ACP host channel answer question, plan, and elicitation dialogs?

Measured 2026-12-14 on Claude Code `2.1.346`. No provider turn was spent: every
measurement below comes from the installed binary's own text and help output, the
prior live spikes in this directory, and the absence or presence of packages on
this machine. **No capability flag changes on this evidence**, and nothing in this
document is a claim that a dialog round trip works.

## The question

`CLAUDE_CAPABILITIES` (`apps/engine/src/providers/claude/discovery.ts`) advertises
`permission_prompts: true` and keeps `question_prompts`, `plan_dialogs`, and
`elicitation` false. The permission ask travels on a per-run MCP tool named by
`--permission-prompt-tool` (`providers/claude/prompt-channel.ts`), which is not the
SDK host channel: print mode never raised a `control_request` for an ask
(`spike-permission-prompt-tool.md`), and five candidate answer shapes for an
`AskUserQuestion` all came back unanswered through that tool
(`spike-question-shape.md`, CLI 2.1.339).

Track 3E asked whether the Claude Agent SDK / bidirectional ACP host transport —
the `control_request` / `control_response` stream on the same stdin/stdout — can
carry those three dialog types. If a clean, documented, token-proofed round trip
works without screen-scraping, the flags flip with live-gate evidence. Otherwise
the flags stay false and this document records what was measured.

## Method

Everything here is model-free. The constraint is deliberate: a question or
elicitation only exists because a model raises it, so proving one requires a live
turn, and a live turn requires operator authorization. What can be measured
without one is the surface: what the installed CLI declares, what its protocol
vocabulary contains, and what the documented result shape says.

1. `claude --version` and `claude --help` (the engine's own capability gate reads
   the same two surfaces).
2. Literal search of the installed binary
   (`~/.local/share/claude/versions/2.1.346`, a 305 MB Mach-O) for the capability
   names the CLI puts in its `init` record and for the control-protocol method
   names.
3. The same search for the user-visible schema text of `AskUserQuestion`, which is
   what the CLI tells a model the tool returns.
4. Presence of any Agent SDK or ACP adapter on this machine: `npm ls -g`, the npx
   cache, and `PATH`.

## Results

### 1. The installed CLI surface (2.1.346)

`claude --version` → `2.1.346 (Claude Code)`, a native `arm64` Mach-O binary.

`claude --help` (319 lines) states, verbatim:

- `--permission-prompts <target>` — "Who answers permission prompts with `--print`:
  `"host"` (the SDK host or `--permission-prompt-tool`) or `"none"` (nobody:
  anything that would prompt is denied automatically; the permission mode still
  decides everything else) **(choices: "host", "none", default: "host")**".
- `--input-format stream-json` — "realtime streaming input"; `--output-format
  stream-json` — "realtime streaming"; `--include-partial-messages`;
  `--replay-user-messages`; `--include-hook-events`; `--permission-mode` whose
  choices include `manual` and `plan`.
- `--permission-prompt-tool` is still **absent** from the help text while the
  parser accepts it (measured on 2.1.339; the flag is proven by the live gate, not
  by a help line).
- There is no `--sdk-url`, no `--stdio`, and no flag naming a host transport: the
  SDK path is the stdio stream itself, not an endpoint.

**A change worth flagging.** In this version the default for `--permission-prompts`
is `host`, and the adapter omits that flag entirely when a run has no prompt
channel (`ClaudeProvider.buildArgs`, `apps/engine/src/providers/claude/provider.ts`).
On 2.1.334 a print-mode run *given* `host` with nothing behind it ran a command
withheld from `--allowedTools`. If the default now behaves like `host`, a channel-less
run could inherit that behaviour. This is not measured for 2.1.346 — it needs one
live turn — and the safe one-line remedy is to pass `--permission-prompts none`
explicitly when there is no channel, rather than depending on a default. It is
recorded here, not applied: changing provider argv on an unmeasured hypothesis is
what `AI_GUARDRAILS.md` L3 and BP8 forbid.

### 2. The protocol vocabulary in the binary (2.1.346)

Byte-search of the installed binary for the names the CLI puts in its `init`
capability array and its control protocol:

| Literal                        | Occurrences | What it is                                                |
| ------------------------------ | ----------- | --------------------------------------------------------- |
| `ask_user_question_unanswered_v1` | 1        | capability name: a question's result may report *why* it went unanswered |
| `interrupt_receipt_v1`            | 1        | capability name (already advertised to the engine)        |
| `request_marker_lists_v1`         | 1        | capability name                                           |
| `sdk_mcp_manifests`               | 3        | capability name: an SDK host sees the MCP server manifests |
| `control_request`                 | 24       | the host channel's envelope                               |
| `can_use_tool`                    | 15       | the SDK host's permission-ask request                     |
| `set_permission_mode`             | 10       | control request subtype                                   |
| `hook_callback`                   | 8        | control request subtype                                   |
| `mcp_message`                     | 6        | control request subtype (MCP traffic through the host)     |
| `plan_approval`                   | 7        | plan-mode vocabulary                                      |
| `ExitPlanMode`                    | present    | the plan tool itself                                      |

The `ExitPlanMode` tool's own description, quoted from the binary: "…to ask 'Is
this plan okay?' or 'Should I proceed?' — that's exactly what THIS tool does.
ExitPlanMode inherently requests user approval of your plan."

That is the most useful structural finding here: **plan approval is a tool call,
not a separate dialog type**. On this adapter a tool call that needs consent is a
permission ask, and permission asks are already answerable. So `plan_dialogs` does
not need a new transport — it needs an observation of `ExitPlanMode` arriving as an
ask and being answered. It has never been observed, so the flag stays false; but a
future live gate for it is one bounded turn with `--permission-mode plan`, not an
SDK integration.

### 3. What the CLI tells a model an answer looks like (2.1.346)

`AskUserQuestion`'s schema text in the installed binary has moved on from the shape
2.1.339 was probed with:

- Questions carry `kind`: `"choice"` (default: pick from 2–4 options), `"text"` (a
  free-text box, no options), `"number"` (a slider between `min` and `max`).
- The result carries `answers` — "User answers collected by the permission
  component … **Keyed by question text**" — plus optional per-question
  `annotations` keyed the same way, and an `unanswered` reason whose values are
  `skipped`, `replied_in_chat`, and `dismissed`.
- The tool warns that a choice question must not offer an "Other" option, "the form
  lets the user type their own answer or leave a question unanswered".

The five shapes measured on 2.1.339 (`answers-map`, `answers-header`,
`answers-array`, `selected`, `plain-text`) all put a **token that was not one of the
offered option labels** into the answer. The schema says an answer is a selected
option label, with free text reachable only through the form's own "Other" path.
So the negative result stands for the shapes that were tried, and the shape the
schema describes — a valid option label keyed by question text, with `kind:
"choice"` — **has never been measured**. That is the single most promising
untested hypothesis on this surface, and it needs a live turn to test.

### 4. What is installed, and what is not

| Thing                                    | Result                                                       |
| ---------------------------------------- | ------------------------------------------------------------ |
| `@anthropic-ai/claude-agent-sdk`          | **not installed**: absent from the global `npm root`, the npx cache, and a bounded search of the home directory |
| `@anthropic-ai/claude-code` in npx cache  | `2.1.76`; its bundled `cli.js` calls an internal `canUseTool` callback returning the same `{behavior, message, updatedInput}` verdict the adapter already builds, so the seam exists inside the CLI — what that package does not contain is the *host* wiring that turns a `control_request` into that callback |
| `@anthropic-ai/sdk`                       | `0.40.1`, the raw API client — not a host channel             |
| `claude-code-acp` on `PATH`               | **absent**; Claude Code does not speak ACP natively           |
| Hermes ACP                                | handshake/`session/new` measured; no `session/prompt`         |
|                                            | (`apps/engine/test/spikes/hermes-acp/README.md`)              |

With no Agent SDK installed there is nothing to read for its documented host API,
and an SDK integration could not be wired or tested here anyway. An ACP path for
Claude would require a third-party adapter that is not on this machine.

## What this proves, and what it does not

Proven, model-free:

- The SDK host channel is the stdio `control_request`/`control_response` stream the
  adapter already speaks for interrupts; there is no separate endpoint flag.
- The installed CLI still declares `ask_user_question_unanswered_v1`, whose
  documented meaning is that the *result* reports how a question ended — including
  a sentinel when the answering client did not answer. It is a result-shape
  capability, not a statement that questions cannot be answered; the earlier spike
  read it the other way and that reading was too strong.
- Plan approval is a tool call (`ExitPlanMode`), so a plan dialog is reachable
  through the permission-ask path rather than a new transport.
- The question answer shape has changed since the last negative measurement, and
  the untested part is exactly the label-valid `answers` map.
- No Agent SDK and no Claude ACP adapter exist on this machine.

Not proven, and not claimed:

- Any question, plan, or elicitation round trip, on any version.
- Whether the SDK host channel raises `can_use_tool` in print mode; it never has
  been observed to.
- What `--permission-prompts` defaults to *behaviourally* on 2.1.346 (the help text
  says `host`; whether a channel-less run can then execute a withheld tool is
  unmeasured and is the risk flagged above).
- Whether the Hermes ACP `elicitation` request (if it exists) round-trips; its
  probe stops before `session/prompt`.

## Decision

**No capability flag changes.** `question_prompts`, `plan_dialogs`, and
`elicitation` stay `false`, and no provider code changed in this track. The
measured surface does not support a round-trip claim, and a claim is what a flag
is.

What would settle each open item, in the order worth spending on:

1. **`question_prompts`** — one bounded live turn in `--permission-mode manual`
   with the per-run prompt tool, asking a `kind: "choice"` question whose options
   are fixed, answered with `{"behavior":"allow","updatedInput":{…,"answers":{<question
   text>: <exact option label>}}}`, and a token the prompt never contains placed in
   the *answer path* (for example as the option label's suffix) so only a delivered
   answer can put it in the final text.
2. **`plan_dialogs`** — one bounded turn with `--permission-mode plan`, asserting
   that `ExitPlanMode` arrives as an ask on the existing channel, is answered, and
   the turn continues.
3. **`elicitation`** — an MCP server in the run's config that elicits during a tool
   call; only after the Agent SDK is installed and its host seam is documented.
4. **The `--permission-prompts` default risk** — one turn with a withheld command
   and no prompt channel, to see whether it runs. If it does, pass
   `--permission-prompts none` explicitly whenever there is no channel.

Each is a live-gate item behind `pnpm live:providers` / `pnpm live:dialog`, which
spend real provider turns and need explicit operator authorization.

## Unverified

- No live model call was made for this spike, by design.
- The binary searches are literal matches on a native build: they prove the strings
  are present, not the code paths that emit them.
- `claude --help` is the CLI's own claim about its flags; only the flags the engine
  already exercises are proven to work here.
- The behaviour of `--permission-prompts` when omitted is unmeasured for 2.1.346.
- The Hermes ACP side of this question was not re-run; the prior probe's results are
  cited, and it did not exercise dialogs.
