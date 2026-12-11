# Claude Dialog Transport And Phase 8 Closure

**Status:** in progress. Task 1 landed at `6efb8cf` and its review round is applied; Tasks 2 and 3
landed together one commit later (the emission and the answer are one round trip). Two operator
rulings fix the scope: `B-22`'s dialog half is being closed by giving the Claude adapter a
dialog-capable transport, and `B-13` is dropped — the bundle stays unsigned and is not
distributed.

**Baseline:** `feat/work-graph-implementation` at `381f0fe`, clean tree.

**Goal:** the record matches the code, a Claude run can put a permission or question
prompt in front of a person and apply their answer once, and the three UX gaps the
acceptance walk names are closed with cases that fail when they regress.

## What is already true (read this before the first task)

- `RunProviderOutput` already carries an `interaction` variant
  (`packages/contracts/src/provider.ts:275-280`) with `provider_request_id`, `type`
  (`question | approval`) and an `interactionRequest`. The executor refuses one whose
  capability is absent (`apps/engine/src/runtime/provider.ts:155-166`).
- The Claude adapter already runs the bidirectional channel: `--print --input-format
stream-json --output-format stream-json --verbose`, and answers an interrupt with a
  `control_request` on stdin (`providers/claude/provider.ts:227-257`, `:320-334`).
- The normalizer already sees `can_use_tool` and deliberately reports it as bounded
  progress, with a case pinning "never as a dialog"
  (`providers/claude/normalize.ts:516-540`,
  `test/providers/claude-normalize.test.ts:557-575`).
- The CLI sends permission asks to the host by default: `--permission-prompts` is
  `"host" (the SDK host or --permission-prompt-tool)` and defaults to `host`, and
  `discovery.ts:88-93` already requires that line.
- The answer wire shape is the SDK's: an inbound `control_request` with
  `request.subtype: "can_use_tool"`, `tool_name`, `input`, `permission_suggestions`,
  `tool_use_id`; the reply is `{"type":"control_response","response":{"subtype":
"success","request_id":<id>,"response":{"behavior":"allow","updatedInput":{...}}}}`
  or `{"behavior":"deny","message":"..."}`. `AskUserQuestion` arrives through the same
  callback with that tool name.

## Invariants

1. Raw provider output stays untrusted: an ask becomes an interaction only through the
   normalizer's typed output, never by an adapter writing an interaction row.
2. A capability is advertised only after its round trip is measured. The manifest flips
   in the task that lands the live gate, not in the task that lands the code.
3. The dialog is answered at most once, and a second answer is refused before the
   provider sees it (the engine already owns that rule; the adapter must not add a
   second one).
4. A deny is a deny: the adapter never turns an unanswered or refused ask into an
   allow, and never widens `--allowedTools` to avoid a prompt.
5. Every task ends with the thermos gate over its own final diff before the next task
   starts; code and docs commit separately.

## Tasks

### Task 1 — Make the record match the code

Target: no document states a fact source contradicts.

- `docs/backlog.md` `B-38`: mark closed with `d585f8a`, and cite the current counts
  (`apps/engine/src/server.ts` 371 lines; `http/routes/nodes.ts` 329;
  `http/routes/transitions.ts` 253; `graph/engine-state.ts` present with
  `loadGraphSnapshot:83`).
- `docs/backlog.md` `B-13`: record the operator ruling — unsigned is accepted, the app is
  not distributed; keep the `codesign` evidence so the claim stays honest.
- `PROGRESS.md` Phase 8 line 198: `B-21` closed in `69fb4d1` with `pnpm perf`;
  measurements are in `docs/performance-budgets.md`.
- `PROGRESS.md` Phase 8 line 197: the provider-echo case exists at
  `test/runtime-supervisor-failures.test.ts:494`; the surviving gap is an adapter argv
  carrying a secret.
- `PROGRESS.md` quick status: Phase 7 is implemented, not "in progress"; Phase 8 is open
  on the dialog gate and the UX gaps below.
- `docs/plans/phase-7-claude-adapter.md` header: replace "planned. No adapter code
  exists yet" with the implemented state and this plan as its remainder.
- `AGENTS.md`: status block and current-next-step, as their own docs commit (operator
  authorized this pass).

Verification: `grep` shows no `Open, next cut` for `B-38`; the phase-7 header names the
adapter as implemented; `git diff --check` clean. No test changes.

### Task 2 — The normalizer turns a permission ask into an interaction

Target: one `control_request` with `subtype: "can_use_tool"` produces exactly one
`interaction` output, and nothing else does.

- Read `packages/contracts/src/interaction.ts` first: `interactionRequestSchema` decides
  what a request may carry (title, description, options, labels).
- `normalize.ts`: `can_use_tool` → `interaction` with `provider_request_id` = the
  record's `request_id`, `type` = `approval`, and a bounded request naming the tool and
  its description. `tool_name: "AskUserQuestion"` → `type: "question"` with the
  question text and options from `input`.
- Replace the "never as a dialog" case with three: approval, question, and an unknown
  subtype staying bounded progress.
- Keep the idempotency rule: the same `request_id` twice yields one interaction.

Verification: `pnpm --filter @work-graph/engine exec vitest run
test/providers/claude-normalize.test.ts` — new cases fail before the change, pass after.
Thermos wave over the diff (it touches a normalizer whose output becomes durable).

### Task 3 — The provider answers the dialog on the control channel

Target: a claimed `approval` or `question` command writes one `control_response` and
nothing else.

- `provider.ts`: keep the pending asks the normalizer reported (request id → original
  `input`), and implement `sendCommand` for the answer kinds: `allow` echoes
  `updatedInput` (the CLI denies an allow that omits it), `deny` carries the message.
- No stdin close while an ask is pending; the `finally` close stays as it is.
- A command naming an ask this process never received is refused, not written.

Verification: provider cases asserting the exact line written for allow and deny, and a
refusal for an unknown request id. The engine's own admission/resolve rules are already
covered and must not be duplicated here.

### Task 4 — The grant sends approval-required tools to the ask, not to the void

Status: landed. `ToolGrant` carries an `ask` list; `resolveToolGrant` sends an
approval-class tool there when `dialogApprovals` is true and withholds it (today's behaviour) when
it is not, so the same profile means "ask a human" on a dialog-capable adapter and "refuse" on one
that cannot ask. `ask` reaches neither flag; the Claude provider refuses a grant whose `ask` set is
non-empty while the manifest advertises no `permission_prompts`, and refuses a tool that appears in
two lists. Hermes passes `dialogApprovals: false` because its approval policy is the child's own.

Target: with dialogs advertised, a tool the profile marks approval-required is offered
to the child so the CLI asks, instead of being withheld.

- `providers/shared/tools.ts`: add an `ask` set to `ToolGrant` — approval-class tools
  that are neither allowed nor denied. The `unattendedApprovals` path keeps its current
  meaning (auto-allow without a human).
- `provider.ts` builds argv from the three lists; `--allowedTools` unchanged, the ask
  set simply absent from both flags.
- Boot validation: a profile with approval-required tools and a dialog-less adapter
  keeps today's refusal, so the failure stays visible.

Verification: tool-grant cases for ask/allow/deny, and the argv case showing an ask tool
in neither flag. `apps/engine` typecheck.

### Task 5 — Capability flips only with the live proof

Status: **flipped.** On 2026-12-08 with Claude Code 2.1.339 the gate ran all three modes against the
adapter's own prompt channel and passed:

```
== dialog gate (none)
interactions: 0
PASS: the deny list refused the command and the turn settled.
== dialog gate (host)
interactions: 1 (answered toolu_01CdbvZegHm4Dye2rnd8L1Ks)
PASS: the prompt tool carried the ask, one answer ran the command, and a second answer was refused.
== dialog gate (unanswered)
interactions: 1
interrupted: true
late answer: provider_run_not_live
PASS: an unanswered ask was refused at settlement, the turn settled as interrupted, and the command never ran.
```

`CLAUDE_CAPABILITIES.permission_prompts` is now `true` in `discovery.ts`; `question_prompts`,
`plan_dialogs`, and `elicitation` stay false. `capability-conformance.test.ts` gained the matching
assertion (a manifest that claims prompts must carry the `sendCommand` seam), and `pnpm check` runs
97 files / 2,048 tests green. Two facts came out of making the gate pass, both recorded in the
adapter:

- `--permission-mode manual` is required with the prompt flags. Without it the default mode lets a
  call outside the allow list run and never consults the prompt tool.
- The probe command must be one the CLI treats as needing approval. A bare `echo` is auto-approved
  even in `manual` mode; writing into the workspace (`echo … > wg-dialog-probe.txt && cat …`) asks.
  The gate's command is now that write, and the write is the proof the call ran.

The full path is measured live: `apps/web/e2e/live-approval.spec.ts` (`pnpm live:dialog`) starts a run
from the browser, sees the panel carry the CLI's own command, clicks Approve, and then reads the file the
approved command wrote in the run's workspace — 10.4 s, one Haiku turn. It found two defects the
deterministic suite could not: `interaction.requested` was absent from the board-state events the web
client refreshes on (a waiting dialog stayed invisible), and the brief never disclosed approval-class
tools, so the model answered without acting.

Beyond the provider, the product path is measured: `apps/engine/scripts/live-engine-dialog.ts` starts a run
over HTTP, reads `interaction.requested` off SSE, answers it with `POST /api/runs/:id/commands`, and reads
`run.completed` plus the file the answered command wrote. Two defects surfaced only there and are fixed with
regression cases: the command route gated `answer` on `mid_run_input` (so the very answer that unblocks a
print-mode run was refused), and the delivery race reported `command_delivery_timeout` from its losing branch.

The unanswered case is the `unanswered` mode above: the ask arrives, nobody answers, the gate cancels,
and the run settles `interrupted` with the command unrun; an answer sent afterwards is refused
`provider_run_not_live`, which is the plan's last bullet ("expires with the run instead of lingering
as answerable against a dead session") measured rather than argued.

Earlier, 2026-12-07 with Claude Code 2.1.334 and `claude-haiku-4-5-20251001`:

- `--permission-prompts host --permission-mode manual`: a Bash call withheld from `--allowedTools`
  ran, and no `can_use_tool` record ever arrived. The adapter's ask path was never reached.
- `--permission-prompts none --permission-mode dontAsk`: the same call ran. The help text's
  "anything that would prompt is denied automatically" did not hold for the launched mode.
- `--disallowedTools Bash`: refused, and the turn settled with "Bash is disabled in this session".

So the prompt target is inert in a print-mode run without a host, and the grant's deny list is the
enforcement that actually works. `permission_prompts` stays false; the ask/answer code stays landed
and dormant; the probe passes on both observations today and fails loudly the day a version starts
asking.

The transport was then measured on 2026-12-08 with Claude Code 2.1.339
(`docs/research/spike-permission-prompt-tool.md`, `apps/engine/test/spikes/claude-dialog-transport/`).
It is the MCP prompt tool, and it works: with `--permission-prompts host
--permission-prompt-tool mcp__wg-spike__ask_permission` plus `--mcp-config`/`--strict-mcp-config`,
a Bash call in `--permission-mode manual` reached the tool with
`{tool_name, input, tool_use_id}`; answering `{"behavior":"allow"}` ran the command and answering
`{"behavior":"deny","message":…}` refused it (`permission_denials` recorded, `is_error: true`).
No `control_request` appeared in any of the four runs, so the adapter's existing `control_response`
answer path cannot fire in print mode. Flipping therefore needs a per-run stdio MCP server we host,
not a manifest edit — and the answer channel moves there.

Target: `permission_prompts` and `question_prompts` become true together with the proof
that answers them.

- New probe under `apps/engine/test/spikes/` (or `scripts/live-dialog-gate.ts`): one
  bounded real turn that runs a Bash command the allow list does not cover, answers the
  ask once, asserts the tool ran, asserts a second answer is refused, and records the
  raw records. **The spike above is that turn for the allow/deny half**; the second-answer
  and unanswered-ask cases are still to prove.
- The transport itself: **implemented** in `apps/engine/src/providers/claude/prompt-channel.ts` — a
  stdio MCP server per Claude run that exposes one prompt tool, maps `tools/call` to an interaction
  keyed by `tool_use_id`, returns the operator's verdict as the tool result, and denies when no
  answer arrives. Registered with `--mcp-config` and `--strict-mcp-config` so the run inherits no
  other MCP server. Proven against a fake child that connects to the socket as the bridge does
  (`claude-provider.test.ts`: allow, deny, and no-flag-while-off) and against the generated bridge
  run for real (`prompt-channel.test.ts`: handshake, one tool, verdict as the result, a second
  answer refused, an unanswered ask denied on close). The capability stays false until the gate adds
  its two cases below.
- Then `discovery.ts`: `permission_prompts: true`. `question_prompts` stays false until a
  question's answer is mapped into AskUserQuestion's `answers` shape and proves the same round
  trip; nothing else flips (`plan_dialogs`, `elicitation` stay false).
- `docs/adapters/conformance.md`: `permission_prompts` moves from `unmeasured` to `supported` in
  the capability matrix (`:27`), with the gate's date and revision; the unsupported-actions table
  (`:93-96`) changes only what the gate observed. `docs/adapters/claude.md` verification status
  updated.

Verification: the gate's own recorded output; `capability-conformance.test.ts` green
(a claimed capability needs a seam); the manifest parses at the boundary.

### Task 6 — A stalled run looks stalled

Target: the console states "no event for N" as a state, and a case proves a stalled run
is distinguishable from a working one.

- Pure derivation in `apps/web/src/lib/` (last event age vs a named threshold, sampled
  from a passed-in `now`), rendering in `run-console.tsx`.
- `docs/ux-acceptance.md`: the gap row gets its case; re-run `pnpm walk:ux`.

### Task 7 — A review run's own progress is visible

Target: while a review run executes, its progress is readable from the node workspace,
not only the fact that it was created.

### Task 8 — Board legibility at 200 stages, and the file-level rows

Target: one acceptance case asks whether a person can still read a board at 200 stages,
and the four `file-level` rows name a case or state why they cannot.

### Task 9 — B-17's remainder: draw an edge on the canvas

Target: a dependency can be drawn from one node to another on the canvas, with the same
contract the inspector already posts (`POST /api/edges`), and the insert-on-edge paths
still reload once.

Status: landed. The canvas gained a layer switch — `Stages` (unchanged) and `Dependencies`, which
draws work nodes as columns of their stage (`apps/web/src/lib/dependency-graph.ts`) and only the
edges whose two ends are work nodes. A connection drawn between two tasks runs through
`dependencyInput`, which builds the inspector's exact payload, and `board.createEdge` refreshes the
board once on success; the edge type is chosen from the same `EDGE_PHRASE` list the inspector uses,
so a type cannot exist in one place and not the other. Pinned by "draws the task layer and posts the
inspector's payload when an edge is drawn" (`apps/web/test/graph-view.test.tsx`), three
`dependency-graph` cases, and the stage view's criterion unchanged: `pnpm e2e` still passes
"draws no card and no edge for a work node's dependency", and the insert-on-edge transcript shows one
`POST /api/edges` followed by one graph reload. A browser case draws it for real:
`apps/web/e2e/dependency-canvas.spec.ts` drags one task's right handle onto another's left handle,
sees `POST /edges` answer 201, finds one drawn edge, reloads and finds it still drawn. That case also
found the pitfall the jsdom suite could not: the canvas fits itself with a 180 ms animation, so a box
measured mid-fit points where the handle used to be and the drag lands on empty pane.

## Progress and decisions taken while landing

- **Task 1** (`6efb8cf`): `B-38`, `B-13`, `B-21`'s measurement and the Phase 8 bullets now match
  source; `docs/plans/phase-7-claude-adapter.md` states the adapter is implemented. `AGENTS.md`
  was **not** updated: the write is blocked by the protected-file approval gate, which timed out
  without a response. It needs an explicit approval, not a retry.
- **Task 1 review:** one combined read-only pass over `381f0fe..6efb8cf` returned FAIL with five
  findings, all applied: the composer of the split routes is `http/server.ts` (691 lines), not the
  boot entry; `engine-state.ts` exports `appendEngineEvent`, `assertStageOrderFree` and
  `loadGraphSnapshot`, not snapshot persistence; the render budget the harness asserts is 2,000 ms,
  not 800, and `performance-budgets.md` carried a stale "no budget is enforced" status; the
  credential-echo case proves absence and a non-running status, not a refusal; and `conformance.md`
  claimed Claude had no manifest. The review also found the backlog's own ordering section still
  treated `B-13` as waiting on a certificate.
- **Tasks 2-3 review:** both read-only passes returned FAIL and the findings are applied. The
  serious ones: `askInputs` only ever grew, so a run's second ask was unanswerable and a stale
  entry could carry a verdict to the wrong request — entries are now pruned when their
  `control_response` arrives, and an answer is matched to its request by the interaction id the
  engine keys, never by "the one pending ask"; a write to a closed stdin was reported as delivered
  — `writeLine` now reports failure and the command is refused; a question could be emitted with no
  delivery path — the provider gates it on a `CLAUDE_ANSWERS_QUESTIONS` constant that is false until
  the answer shape is proven; an allow could echo `{}` — a missing input now refuses instead of
  fabricating; the human saw only the provider's description — the ask now carries a bounded
  `tool_input` (or says it was truncated); and the grant now names `--permission-prompts none` when
  no dialog is advertised, so a would-be prompt is denied rather than hanging the turn. Tests now
  assert the exact `control_response` body and parse every emitted interaction through
  `runProviderOutputSchema`.
- **Recorded debt from the same reviews:** the engine's delivery path still records a provider
  refusal as an unknown delivery and writes before the answer is durable (both pre-existing, outside
  the adapter); a provider-authored prompt that trips `validateNoSecrets` used to fail the run
  non-retriably; it is now declined on the wire with a reason the model can act on, because
  redaction was considered and refused — masking the value for display would put a command the
  human did not read behind an Approve button, and the rule being protected is storage
  ("No secret storage in SQLite"), not display; a question's answer still
  needs the `AskUserQuestion` response shape; and only the first question in an `AskUserQuestion`
  call is carried. (The shape is now measured, and the assumption behind it was wrong: the host
  prompt tool raises a question and cannot answer one. Five candidate shapes, each proved with a
  token the prompt never contains, all came back "unanswered" —
  `docs/research/spike-question-shape.md`. `question_prompts` stays false; the "first question"
  item is moot.)
- **Third pass (focused, read-only, over the fix commit): PASS** — all nine findings CLOSED.
  Three remained worth acting on and are applied. With the host prompt channel open the CLI waits
  on _every_ ask, so a question or an unreadable ask the adapter cannot surface is now declined on
  the wire (`claude.dialog_declined` becomes a `behavior: "deny"` `control_response`) instead of
  leaving the turn to die at its budget. An answer is matched to the exact interaction id the
  supervisor composes (`i_<runId>_<requestId>`), not by suffix, because request ids may themselves
  contain `_`. And the three claims that had no test — a second ask in one turn, the
  concurrent-execution refusal, and the decline path — now have one each.
- **Debt that pass named and left — all four closed, two of them by measuring that the claim was
  false.** The panel now renders `request.context` (`apps/web/test/interaction-panel.test.tsx` "shows
  the tool's arguments so the decision is about the command", and both browser specs assert the CLI's
  own command reaches the person); the panel sends `approved: false` with the note, the adapter maps
  it to `{"behavior":"deny","message":note}`, and `apps/web/e2e/live-approval.spec.ts` refuses a live
  ask and then reads that the command never wrote its file and the interaction settled
  `rejected`. An EPIPE after `write()` returns true is no longer recorded as delivered: the write's
  callback settles delivery (`providers/claude/stdin.ts`, three cases in
  `test/providers/claude-stdin.test.ts`), and the adapter's `sendCommand` awaits it. And
  `--permission-prompts none` was measured rather than read from help: `none` alone does **not**
  deny — the gate's first `none` run let a withheld command execute with no ask at all, which is why
  the assertion is that `--disallowedTools` refuses, and why the adapter omits the flag entirely when
  no dialog is advertised instead of trusting it.
- **One ordering stays by design:** the provider is written before the answer's resolution is
  committed, so the durable row is a claim (written first) plus an apply (after the write). A crash in
  between leaves the command claimed, the sweep expires it as unknown, and the interaction still
  waiting — a second answer cannot double-run the tool because the ask it names is pruned from the
  adapter, so the retry is refused instead of delivered.
- **A provider's refusal is no longer an unknown delivery:** `ProviderRunError` carries `delivery:
"refused" | "unknown"`, the two dialog refusals (`provider_dialog_unknown`,
  `provider_dialog_undelivered`) set it, and the delivery records them as
  `COMMAND_PROVIDER_REFUSED` — a rejection the human sees — while everything else still expires as
  unknown (`test/runtime-supervisor.test.ts` "records a provider's refusal as a rejection, not an
  unknown delivery").
- **Tasks 2-3** (one commit): the normalizer's dialog switch is read from the run's own
  snapshotted manifest (`permission_prompts` / `question_prompts`), not from a second constant, so
  an ask becomes an interaction exactly when the adapter says a human can answer it. While both are
  false the adapter behaves as before: bounded progress. The provider answers on the same channel
  the interrupt already uses (`control_response` with `request_id`), echoes the original input on
  allow, and refuses an answer it cannot map. A question's answer is **not** delivered yet: mapping
  a text answer into AskUserQuestion's `answers` shape needs its own proof, so `question_prompts`
  stays false and no question interaction reaches a human.
- **One ask at a time** is the transport's own rule — the CLI blocks the turn on the ask — so the
  adapter answers the single pending request and refuses when the set is not exactly one. The raw
  tool input is held in memory to echo on allow and is never persisted.

## Order

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9. Task 5 blocks 4's manifest half; task 2 is the
prerequisite for 3, and 3 for 5. Tasks 6-9 are independent of the adapter and may be
reordered by whoever picks them up.

## Risks

| Risk                                                     | Mitigation                                                                             |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A permission ask arrives with no human and hangs the run | The run budget and lease expiry already settle it; the console shows the waiting state |
| Allow without `updatedInput` is denied by the CLI        | Echo the original input on allow, with a case for it                                   |
| A claimed capability outruns its proof                   | The manifest flips in Task 5 only, with the gate's output quoted                       |
| Two answers reach one ask                                | The engine's admission check refuses the second; the adapter writes one response       |
