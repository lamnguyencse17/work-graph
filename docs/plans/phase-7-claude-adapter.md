# Phase 7 — Claude Code Adapter Plan

**Status:** implemented, Tasks 1-7. `apps/engine/src/providers/claude/` holds the probed
manifest, the stream-json normalizer, the process provider, the child environment and the factory;
the live turn gate passed on both CLIs. What remains from this plan is Task 5, the dialog seam:
it was resolved as not adopted at the time, and an operator ruling has since chosen to adopt it.
That work is Tasks 2-5 of
`docs/plans/dialog-transport-and-phase-8-closure.md`, and it flips `permission_prompts` and
`question_prompts` only after a live ask is answered once.

**Baseline:** `feat/work-graph-implementation` at `1048ee2` (Phase 6 complete).

**Goal:** The same graph, reviewer, retry, continuation, and interaction flow runs against Claude Code at the capabilities the installed version actually proves, and unsupported controls are visibly disabled rather than quietly broken.

**Authoritative sources read for this plan:**

- `MASTER_PLAN.md:685-699` — Phase 7 scope and exit criteria.
- `docs/adapters/claude.md` — position, process contract, capability contract, event mapping, ordering, prompt lifecycle, session continuity, permissions, security, verification status.
- `docs/adapters/conformance.md:41-73` — completion evidence, prompt lifecycle, unsupported actions.
- `apps/engine/src/runtime/provider.ts:40` — `providerCapabilityManifestSchema`, the shape every capability must satisfy.
- `apps/engine/src/providers/hermes/discovery.ts:140-158` — the manifest shape and comments the second adapter is written against.
- `docs/research/zclaude.md` — session semantics evidence (finding references throughout `claude.md`).
- Installed CLI: `claude 2.1.333` at `~/.local/bin/claude`. Version and `--help` text are read at implementation time, not assumed from `claude.md`'s 2.1.332 observation.

## Verified capability decision (to be re-confirmed by Task 1)

The Phase 5D live gate measured the stream-json surface on 2026-11-30: a turn with usage and cost, partial deltas behind `--include-partial-messages`, a declared capability array on the `init` record, mid-run input arriving as a **queued follow-up turn** rather than in-flight, and interruption as a `control_request` that settles `terminal_reason: "aborted_streaming"`.

What that gate did **not** prove: any permission, question, plan, or elicitation dialog. Those stay `false` in the manifest until their own live proof exists, and `docs/adapters/conformance.md` records them as unobserved rather than false.

## Invariants

1. Raw provider output is untrusted data. It never changes policy, retry classification, workspace scope, or approval state.
2. Work Graph never copies Claude credentials, reads its keychain items or token files, or passes an API key. The child inherits the operator's existing authentication.
3. Work Graph secrets (`LOCAL_TOKEN`, `WORK_GRAPH_*`) are removed from the child environment.
4. No TUI, no screen scraping, no in-process preload, no monkey-patching. Stream-json over stdin/stdout only.
5. Terminal classification reads `is_error` and `terminal_reason`. `subtype` alone is never completion: a refused run reports `subtype: "success"` with `is_error: true`.
6. Provider ids are preserved and correlated: session, prompt, message, tool call, dialog, subagent. Text matching is a bounded, labelled fallback only.
7. An idle state, stdout silence, and process exit are never completion.
8. Resume only the exact recorded session id with a matching runtime snapshot. Never `--continue`, never `--resume latest`, never a picker.
9. A capability is advertised only when the provider port has a seam for it and a test asserts the pairing.
10. Every run persists the immutable snapshot: Claude version, model, provider, permission policy, capability set, executor profile, policy version.

## Tasks

### Task 1 — Capability discovery and manifest

Status: implemented at `e6ea34b`. Seven cases; the manifest is derived from `claude 2.1.333`'s own help text, and the version line it gates on is computed from the recorded version rather than restated beside it.

Probe the installed CLI at implementation time (`claude --version`, `claude --help`), export one `CLAUDE_CAPABILITIES` constant in `apps/engine/src/providers/claude/discovery.ts`, and parse the `init` record's declared capability array as evidence rather than replacing it. A version whose help text lacks a required flag must fail closed at construction with `invalid_provider_capabilities`, not degrade silently.

Verification: the manifest parses against `providerCapabilityManifestSchema`; a conformance test asserts each claimed capability has a seam; a missing-flag fixture fails construction; the recorded version and probe date appear in `claude.md`.

### Task 2 — stream-json record normalization

Status: implemented at `e6ea34b`. Twenty-six cases.

Both thermos passes returned FAIL on the first cut, and the findings were real: a token pair near the double maximum summed to `Infinity` and failed the payload schema at append, after the output was built; a 40,000-character message was silently truncated to 32,000 and still reported complete; a result whose session id did not match was discarded entirely, leaving no terminal fact while later frames were still accepted; tools open at the stream's end stayed `started` forever. Each is fixed with the case that fails without the fix.

Two structural findings were accepted too: the reducer's state became a required argument (a caller that omitted it got a fresh pipeline per line and nothing failed), and the limits the module restates were replaced by exports from the contract that enforces them (`PROVIDER_TOOL_CALL_ID_MAX`, `PROVIDER_COMPLETION_SUMMARY_MAX`, `PROVIDER_CORRELATION_TOKEN`).

Recorded as debt, not dropped: `message.id` is not carried on `assistant.message.delta` or `assistant.message.completed`, so two consecutive assistant messages cannot be told apart and a queued follow-up turn concatenates into one blob. Carrying it needs a payload change, which the plan keeps out of a mid-phase adapter task.

One pure function from a parsed record to `RunProviderOutput[]`, covering `init`, assistant deltas, complete messages, tool use and results, usage, control requests and responses, and the terminal `result`. Malformed, duplicated, and post-terminal records are discarded with a bounded diagnostic, never thrown into settlement.

Verification: fixture cases per record kind, including the refused-run shape (`subtype: "success"`, `is_error: true`, zero usage), a duplicate `init`, a post-terminal record, an oversized line, and a missing session id.

### Task 3 — Process provider

Status: implemented at `41f6a76`, review fixes at `06e6f93`. Seven fake-binary scenarios.

The second thermos wave (a re-review of the fix round plus this task) returned FAIL on both passes. The settlement order was wrong: the caller's abort signal was read before the terminal record, so a cancellation losing the race with a finished run recorded that run as interrupted. The terminal record is read first now, and a cancellation with no terminal record stays a cancellation. The same wave found seven duplicated test cases - the schema boundary test's vacuity guard had landed in only one copy - so the file is deduplicated, the guard survives, and two cases were added: a cut completion summary announcing itself, and a late signal not relabelling a finished run.

Accepted structural finding: the child-process layer had been copied between the two adapters and already drifted (one awaited its own termination, the other fired it and forgot), so framing, group signalling, the delay, and the terminate-and-escalate sequence moved to `providers/shared/process.ts` and both adapters call them. The Hermes adapter's 80-plus provider tests stayed green through that extraction, which is the evidence the refactor preserved behaviour.

Recorded rather than silently deferred:

- `detectClaudeCapabilities` has no production caller yet. The factory in Task 6 is what consults it; until then the manifest is an assertion, and this plan says so instead of treating the gate as wired.
- `message.id` is still not carried on assistant outputs (deferred from Task 2).
- The two `environment.ts` modules still differ per adapter (each strips its own key set), and the two `stop()` sequences keep their adapter-specific ordering; only the shared facts moved.

Spawn the child in the run workspace with print mode, stream-json in and out, explicit tool allow/deny, bounded turns and spend, and the recorded session id. Abort is a `control_request`; process exit alone never settles a run. Cleanup kills the process group and never leaves an orphan.

Verification: fake-executable lifecycle tests (startup, streaming, terminal success, terminal error, abort, timeout, early exit with no terminal record, stderr noise); no credential or control variable in argv; no orphan after abort.

### Task 4 — Session identity, resume, and continuation

Status: implemented with Task 3, cases added at `06e6f93`+ (`claude-provider.test.ts`, ten cases).

The engine side already exists and the Claude adapter joins it rather than reimplementing it: `executeProvider` parses every output through `runProviderOutputSchema`, persists the `session` output as the run's session id, validates the adapter snapshot at the same boundary, and quarantines a run whose recorded identity does not match. The adapter supplies two facts and nothing else — a `session` output from `init`, and `validateResume`, which refuses a profile, provider-name, or CLI-version change.

Two cases pin the adapter half: a session recorded under another snapshot is refused, and a session-less run carries no resume flag at all.

Recorded decision: a snapshot mismatch fails the run visibly instead of silently continuing. `planContinuation` exists for the late-answer path, where no provider identity is available to compare; on the execution path the recorded identity is in hand, so a mismatch is a fact the operator should see rather than a reason to start a second session behind their back.

Persist the session id and the immutable snapshot with the same lease-fenced compare-and-set the Hermes adapter uses. Resume only when the id is present, `exact_resume` is true, and the snapshot matches; otherwise `planContinuation` starts a continuation run with no session of its own.

Verification: resume with a matching snapshot; refusal on a mismatched model, permission policy, or version; continuation when no session exists; the continuation carries `continuation_of` and the copied snapshot.

### Task 5 — Dialog seam adoption

Status: resolved as not adopted, at `3359092`.

The plan asked for the dialog record to be normalized into the `interaction` variant and gated at the executor. Building it changed the answer: with every Claude dialog capability false, translating a permission ask into an interaction produces a prompt in front of a human whose answer nothing can deliver - the gate then fails the run for a dialog the adapter itself created. The adapter reports the ask as bounded activity instead, and the case in `claude-normalize.test.ts` pins that the output list contains no interaction.

The engine gate is unchanged and still proven: a dialog record from a manifest that did not advertise it fails with `provider_dialog_unsupported` (`apps/engine/test/runtime-*.test.ts`, Phase 6 Task 1). Adoption waits for a live gate that proves a Claude dialog, per `docs/adapters/claude.md`.

Verification: a permission ask produces exactly one progress output and no interaction; the conformance row stays unobserved for every dialog kind.

### Task 6 — Factory, configuration, and server wiring

Status: implemented at `3359092`, hardened at `df65d35`. Seven factory cases.

A provider factory resolved from configuration, alongside `createHermesProviderFactory`, with the binary path, model, permission policy, and turn/spend bounds read from configuration rather than hardcoded. The composition root wires it without changing the Hermes path.

Verification: a run created for a Claude-executor node resolves the Claude provider and records its snapshot; a missing binary fails the run with a classified provider error rather than a crash; the Hermes path is unchanged.

Review round two found the tool policy wrong at both edges, and both were real: an empty deny list - the contract permits it and it is the common case - crashed every run before spawn, while an empty allow list was replaced with `Read`, so a profile that granted nothing produced a child that auto-approved `Read` and a brief that said the tool list was empty. Denials are optional now and their flag is omitted when empty; an empty allow list fails closed. The same round extracted the brief compiler both adapters had copied, composed the factories once so a run queue no longer probes the CLI twice per run, made boot validation read the provider's own turn bound, and made resume fail closed when the recorded identity is missing.

### Task 7 — Documentation and conformance

Status: implemented with this commit.

Update `docs/adapters/conformance.md` (the Claude rows move from unobserved where measured, and stay unobserved where not), `docs/adapters/claude.md` (recorded version, probe date, what was measured), and `PROGRESS.md`.

Verification: every row names its evidence; no capability is described as proven on the strength of a flag.

## Deferrals this phase created or found

- Scope, network access, and approvals are enforced at the tool layer (`providers/shared/tools.ts`, `08825aa`), decided by the operator: a read-only scope withholds the write tools, no network withholds the network tools, and a command tool needs an approval path, enabled with `WORK_GRAPH_CLAUDE_UNATTENDED_APPROVALS=1`. This bounds what the model is offered. It is not a syscall sandbox: a granted command tool still runs with the engine user's reach, which is why such a grant requires the approval path rather than arriving from the profile alone. A spawn-level sandbox remains the only enforcement below the tool layer.
- A Hermes profile's `tool_permissions` do not reach `--toolsets`; the Hermes grant comes from `WORK_GRAPH_HERMES_TOOLSETS`. Decided as far as the CLI allows: the run's profile now decides the brief's allow list, deny list, and withheld reasons (`hermesToolGrant`), while `--toolsets` stays operator-configured because Hermes selects groups, not individual tools. Expressing the per-tool grant in toolset terms needs a documented toolset vocabulary.
- `message.id` is still not carried on assistant outputs.

## Validation

Per task: focused suite plus `pnpm typecheck`. Phase gate: full source-only `pnpm check` after `rm -rf apps/engine/dist apps/web/.next apps/web/tsconfig.tsbuildinfo`, gitleaks over every changed file, `git diff --check`. Every number quoted is an observed run against a named revision.

A live gate for Claude is authorized separately and is not implied by this plan. Until it runs, no dialog capability is advertised and no turn content is claimed as verified.

## Risks

| Risk                                                   | Mitigation                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| A queued "mid-run" input is mistaken for steering      | The manifest says what the surface does; the console renders it as a follow-up |
| `subtype: "success"` closes a refused run              | Completion reads `is_error` and `terminal_reason`; that shape is a fixture     |
| Adapter drift from the Hermes contract breaks the flow | One `RunProviderOutput` contract, one snapshot boundary, one conformance test  |
| A dialog is advertised from a flag rather than a proof | Capability stays false until a live gate proves the round trip                 |
| Process orphans outlive a cancelled run                | Kill the process group, assert no orphan, and never settle on exit alone       |
