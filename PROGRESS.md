# Work Graph - Progress

## Quick status

| Field                  | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Current state          | Phase 9 closed. The newest work is the ask's image attachments (`6ee7c9a`) and the `advance_pending` note a card shows when its lane names a next step that needs a person (`1ff66e3`); before that, the ask's limits and escalation, one archive per run, one file per artifact, and a card deleted for good. Gates at that point: `pnpm check` 114 files / 2,201 tests, `pnpm e2e` 12, `pnpm walk:ux` 71 pass / 2 `live`. The sections below are the record, newest first. |
| Phase 8 record | Phase 8 closing: the exit-criteria group is closed with recorded evidence (`pnpm e2e` 11 specs, `pnpm perf`, `pnpm live:providers` on both CLIs, Decision B derived toolsets, `pnpm walk:ux`). The Claude dialog transport is closed: `permission_prompts` flipped to true on the measured per-run MCP prompt tool (`apps/engine/src/providers/claude/prompt-channel.ts`), and `apps/engine/scripts/live-dialog-gate.ts` passed all three modes live on 2.1.339 — `none` (deny list refused), `host` (`interactions: 1 (answered toolu_01CdbvZegHm4Dye2rnd8L1Ks)`, command ran, second answer refused), `unanswered` (`interrupted: true`, late answer refused `provider_run_not_live`, command never ran). The product path is measured too: `apps/engine/scripts/live-engine-dialog.ts` starts a run over HTTP, reads `interaction.requested` off SSE, answers it with `POST /api/runs/:id/commands` (201 → `run.command.applied`), and reads `run.completed` with the file the answered command wrote. Two defects were fixed on the way, each with a regression case: `answer` was gated on `mid_run_input` (it is a dialog resolution, not mid-run input), and `deliverOnce` reported `command_delivery_timeout` from the losing branch of its race. The browser half is covered too: `apps/web/e2e/dialog-approval.spec.ts` opens the seeded waiting dialog, asserts the approval's own arguments travel with it, clicks Approve, and reads the durable answer back off `GET /api/runs/:id/commands`; `apps/web/e2e/live-approval.spec.ts` (`pnpm live:dialog`) goes further — the browser's Run button starts a real CLI turn, the panel carries the CLI's own command, Approve reaches the child, the run completes, and the file the answered command wrote is on disk (10.4 s). That last gate found and closed two defects: the board never refreshed on `interaction.*`, so a waiting dialog was invisible, and the brief never disclosed approval-class tools, so the model answered instead of asking. The dialog panel's refusal is measured the same way: `live-approval.spec.ts` also refuses a live ask, then reads that the command never wrote its file and the interaction settled `rejected`. Phase 8's recorded dialog debt is now closed: the panel renders the tool's arguments and sends `approved: false` with the note; a provider refusal is recorded as `COMMAND_PROVIDER_REFUSED` instead of an unknown delivery (`ProviderRunError.delivery`); an EPIPE after `write()` was accepted no longer counts as delivered (`providers/claude/stdin.ts`, three cases); and `--permission-prompts none` was measured not to deny anything on its own, so the deny list stays the enforcement. The question dialog is now measured rather than assumed: `docs/research/spike-question-shape.md` shows the host prompt tool raises an `AskUserQuestion` (same `tools/call` transport, question nested in `input.questions`) and cannot answer it — five shapes, each proved with a token the prompt never contains, all returned unanswered, and a two-question call behaves the same. `question_prompts` stays false on this transport; the CLI's own `ask_user_question_unanswered_v1` says the same. The last recorded debt in that area is closed without redaction: an ask whose payload carries a credential value is now declined on the wire with a reason the model can act on (`normalize.ts` `dialogFrom`, `provider.ts` channel branch) instead of dying as `invalid_provider_output`, so nothing carrying the value is stored and the turn continues — proved by `claude-provider.test.ts` "declines an ask that carries a credential, and the run keeps going" (deny verdict, no interaction, completion, and the token absent from the message). The refusal is also visible to the operator, not only to the model: the channel path yields a bounded `claude.dialog_unreadable` progress event carrying `reason` and the ask's id and never the value, mirroring the control path, so an adapter-side refusal cannot hide behind a model that moved on. `question_prompts`, `plan_dialogs`, and `elicitation` stay false. Phase 7's record: `docs/plans/phase-7-claude-adapter.md`covers capability discovery, stream-json normalization, the process provider, session/resume/continuation, dialog-seam adoption, factory wiring, and documentation. Tasks 1-2 are implemented at`e6ea34b`after both thermos passes returned FAIL and their findings were fixed. Task 3 (process provider) is implemented at`41f6a76`with review fixes at`06e6f93`: settlement reads the terminal record before the caller's signal, the two adapters share their child-process layer, and the contract's last hand-copied bound is exported. Task 4 (session identity, resume, continuation) is implemented with Task 3: the engine already persists the session and validates the snapshot at the boundary, and the adapter joins it with two facts plus the cases that pin a refused mismatch and a session-less start. Task 5 (dialog seam) was resolved as not adopted at `3359092`: with every dialog capability false, translating a permission ask into an interaction would create the prompt the gate then refuses, so the ask is bounded activity and a case pins that no interaction is emitted. Task 6 (factory, configuration, server wiring) is implemented at `3359092`and hardened at`df65d35`: the factory answers only for a Claude run, its probe is the caller the capability gate was missing, and round two's real findings - an empty deny list crashing every run, an empty allow list silently granting Read, a per-run CLI probe, boot validation accepting a bound the provider refuses, a copied brief compiler, and a vacuous resume check - are all fixed. Task 7 (documentation) is complete with the adapter doc's implementation map and the conformance rows. Phase 7's adapter is complete: its live turn gate passed on both CLIs, and the live Claude dialog gate is now a planned task (`docs/plans/dialog-transport-and-phase-8-closure.md`). The third review round closed a cached probe failure (one bad moment answered `executor_unavailable`for the process lifetime), boot validation that ran for a disabled adapter, a narrowed-then-widened profile type, a duplicated empty-tool-list guard, and a continuation planned as a resume the adapter can only refuse; those are`6f3089c`and`9ac5e11`. Decision A was taken at `08825aa`: scope and network are enforced by deriving the child's tool lists from the profile - read_only withholds writes, no network withholds the network tools, an explicit denial wins - and withheld tools are denied on argv and named in the brief. Command tools are gated on an approval path rather than on the profile alone (`WORK_GRAPH_CLAUDE_UNATTENDED_APPROVALS`), because one shell command reaches past the workspace; the tool layer bounds what is offered, and a spawn sandbox remains the only enforcement below it. Decision B closed at `B-23`: `--toolsets` is derived from the executor profile inside the operator's ceiling, with a group that is wider than a per-tool grant disclosed (`widened`) and a ceiling gap refused by name. Phase 6 complete: `docs/plans/phase-6-human-interaction-loop.md`defines the interaction ingestion seam, answer resolution, reviewer runs, continuation runs, and waiting surfaces; Task 1 (interaction ingestion seam) is implemented at`574439f`; Task 2 (answer delivery and first-writer-wins resolution) is implemented at `ef76b8d`. Task 3 (reviewer runs and approvals) is implemented at `2ff753e`after its thermos pass: approvals record their approver, a completed run creates a separate review run, and a reviewer that duplicates the executor is refused with a visible event. Task 4 (continuation runs) is implemented at`ff48c44`: a late answer continues the run in a new attempt, records `run.continued`with`late_answer: true`, and is refused with a visible code once the chain reaches its bound. Task 4's thermos pass returned FAIL on both reviewers (refusal never terminal, late apply non-atomic, one dialog seeding several continuations, wake wired to an unused service) and all four were fixed at `e66df1a`, with the answer-validation and caller-supplied-attribution gaps recorded rather than papered over. Task 5 (waiting surfaces) is implemented at `1f02df2`: the node workspace renders the waiting dialog with options, disables unsupported controls with the provider's own reason, and warns that answering a finished run continues it. Task 6 (documentation) is implemented: the ingestion, resolution, reviewer, and continuation contracts are recorded in `docs/adapters/conformance.md`with the test that proves each, no adapter is documented as advertising a dialog, and the live dialog gate's required proof is listed. Phase 6 is complete pending the adapter live gates that remain behind operator authorization. Phase 5D closed: live gates verified ACP on the connected Hermes home (turn, tool call, usage, cancel, no orphans) and Claude stream-json (turn with usage and cost, partial deltas, capability array, queued mid-run input, interrupt settling`aborted_streaming`, exact-id resume). Executor switching is implemented at `c26fa52`, `32f9b82`, and `ad69239`: `POST /api/runs/:id/retry`replaces a settled run on another platform, profile, or model with the same node and lineage and a fresh session, because a session id belongs to the provider that produced it; the run still in flight is refused, a cross-platform profile is refused before queueing, and the scheduling event names what changed. The brief now carries the prior run's conclusion, read from the`run.completed`summary, so a switch keeps the work when it cannot keep the conversation. The node panel offers the switch from the place the executor is chosen, bounded to the node's newest settled run and to its saved executor - never the unsaved draft - and the live-run note says which executor the run in flight keeps.`change_platform`therefore has behaviour behind it in the contract's retry-action vocabulary; Task 17 conformance matrix is published; Phase 5A Tasks 1-9 and Phase 5C Tasks 10-13 remain the node, command, endpoint, attention, and console baseline. **Exit-criteria wave:**`B-38`split`server.ts`from 1,262 to 691 lines across`graph/engine-state.ts`, `http/routes/nodes.ts`and`http/routes/transitions.ts`; `B-20`ran the browser suite for the first time and found the seed writing a deleted`column_id`and interstitial work refused at creation, both fixed;`B-21`publishes measured budgets (snapshot 22 ms of the 400 ms ceiling, render 173-251 ms of the 2,000 ms ceiling the harness asserts);`B-22` walked both live turn gates (`LIVE GATE OK`on hermes and on claude) and the Claude one found that 2.1.334 needs`--verbose`with stream-json printing;`B-23`derives`--toolsets`from the profile.`B-24`walks the UX acceptance map with`pnpm walk:ux`, records 23 pass / 0 file-level in `docs/ux-acceptance-walk.md`, and its first run found the console hiding a failed run's own retry reason, now fixed. Its three named gaps — a stalled run indistinguishable from a working one, a review run's progress invisible, and no readability case for a large board — were closed with cases at `0472a44`and`9dc6c73`. Latest root `pnpm check`: 2,039 passed at `06c2b67`. |
| Implementation started | Yes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Tasks complete         | Phase 1: tooling, contracts, graph, workflow, persistence, whole-core review; Phase 2: engine HTTP, web shell, board/graph, accessibility, E2E; Phase 3: durable SSE replay, bounded live events, database queue/leases, supervisor, simulated provider, retries, recovery, cancellation, workspaces; Phase 3.1: thermos lease fencing, canonical lifecycle, shared run commands, explicit settlement, SSE separation, error/lifetime hardening; Phase 4 Tasks 1-7: provider output/session/runtime identity, Hermes discovery, JSONL normalizer, process provider, resume guards, Fastify/SSE integration, docs; Phase 5A Tasks 1-9: node/stage contracts, ADR, additive and stage-node migrations, deterministic backfill, canonical repository projection, stage creation, canonical board/graph, settings and policy history, role-aware workspace, interstitial edge insertion; Phase 5C Task 10: durable idempotent run commands, atomic replay, compare-and-set claim/apply, fail-closed stale claims, contract and database invariants; Phase 5C Task 11: command endpoint and capability gate, interrupt-to-cancel mapping, one acceptance event per created command, executor apply-once over the provider seam, bounded delivery with unknown-outcome settlement, owner-excluded claim expiry, command read route; Phase 5C Task 12: derived attention inbox with no persisted second status, structure-only items, stale and superseded suppression, reclaimed and unclassifiable retries, bounded completion history, local acknowledgements; Phase 5C Task 13: replay/live run console, event-id dedupe, tool pairing, derived run status, usage and retry history, capability-gated steer and interrupt with acceptance distinct from application, SSE proxy query and cursor forwarding; Task 17 conformance matrix published and reviewed; Phase 5D Task 14: strict provider capability manifest, boundary validation, steering-alias coherence, cross-field invariants, Hermes surface advertisement and run snapshot; Phase 5D Tasks 15-17: ACP connected-home gate, Claude stream-json live gate, conformance matrix with a capability seam test; Phase 6 Task 1: provider dialog output and capability gate, idempotent interaction ingestion keyed on the adapter request id, run entry into `waiting_input`/`waiting_approval`, and one settleable-status set shared by failure, terminal writes, and the queue compare-and-set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Tasks in progress      | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Blocked tasks          | The installed Claude CLI cannot report a context-window value or an elicitation prompt without a live turn; `plan_dialogs` and `elicitation` stay false until one is observed. AGENTS.md's status paragraph and current-next-step line were corrected in a later commit, with the operator's approval, to the same gates as the rest of this pass.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Phase 3 commit         | 737ad3a - add durable SSE and run supervisor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Phase 3.1 commit       | aa1d094 - harden run lifecycle and supervisor error paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Phase 4 commit         | a5911c6 - add Hermes provider adapter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Remote                 | https://github.com/lamnguyencse17/work-graph                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Tests run              | Latest source-only `pnpm check` at `ad69239`: 70 files, 1,761 tests passed (Phase 7 Tasks 1-6: 7 capability cases, 21 normalizer cases, 11 provider cases, 8 factory cases). Phase 6 Task 2 coverage: four resolver cases and four supervisor scenarios (an answer resolves and resumes; a second is refused before delivery; a malformed answer is refused without delivery; a delivery failure leaves the interaction waiting and the command expired). Earlier at `574439f`: 59 files, 1,643 tests passed; two new supervisor scenarios cover dialog ingestion and the capability refusal. Earlier gate at `27c9293`: 59 files, 1,641 tests passed; `pnpm build` passed; typecheck passed; gitleaks found no leaks in any changed or new file; `git diff --check` passed. Task 14's own gate at the time was 58 files, 1,637 tests. Manifest coverage: complete parse, missing and invented capabilities, bad and empty access modes, cost without usage, exact resume without session identity, fail-closed parser reason, alias/manifest disagreement at the snapshot boundary, an incomplete profile at construction, a non-string legacy `tier`, and the persisted run snapshot in the integration run. Reviews: Task 14 returned PASS with five findings (three mediums closed, two lows recorded); the Phase 5D thermos wave returned security FAIL and quality PASS and its findings were fixed in `27c9293`. Playwright ran green for the first time under `B-20`: `pnpm e2e`, 9 specs, 15.7 s, exit 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Runtime data created   | No live provider data; tests use temporary databases/workspaces and generated fake executables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## A step only a person can take is a hand-off, not a failure

- [x] Every brief carries the hand-off: some steps are a person's — sign-in, a
      one-time code, a CAPTCHA, a consent or permission prompt, a payment or card
      confirmation, a file picker — and a run must never take one. It stops and ends
      its answer with `HUMAN_REQUIRED <kind> <url|-> — <what to do>`, where the kind
      is a closed set. A run whose grant reaches a page is told that the page it
      names is opened for the person. Evidence:
      `packages/workflow/test/compile-brief.test.ts` — "the human hand-off" (the
      marker, the seven kinds, the CAPTCHA prohibition, and the page sentence
      appearing only when the grant reaches a page).
- [x] Settlement parses the marker (`apps/engine/src/runtime/human-action.ts`):
      known kind, http(s) page or `-`, no credentials in the address, instruction
      bounded at 300 characters with control characters stripped. It strips the line
      from the answer the thread quotes, records `human_required { run_id, kind, url,
      host, instruction }` on the card, and publishes `node.human_required`. The run
      stays *completed*: it finished its turn. Evidence:
      `apps/engine/test/runtime/human-action.test.ts` (11 cases, including the
      no-page form, the unknown kind, the credential-bearing address and the
      instruction bound); `apps/engine/test/runtime-supervisor.test.ts` — "hands a
      human step to the card and keeps the marker out of the thread".
- [x] The card opens the page in the browser the agent itself drives:
      `POST /api/browser/open` asks the CDP endpoint (`WORK_GRAPH_BROWSER_CDP_URL`,
      default `http://127.0.0.1:9222`) for a tab, refusing anything that is not
      http(s) or that carries a username/password, and naming the endpoint when it
      does not answer. Evidence: `apps/engine/test/http/browser.test.ts` (7 cases,
      including the PUT `/json/new?<encoded url>` shape against a stand-in endpoint
      and the 409 with `cdp_url` in its details).
- [x] The card shows it: a chip naming the kind and the host on the board, and in
      the run panel the instruction, the address, "Open the page", and no button at
      all for a step that has no page. The note is keyed to its run, so a newer run
      retires it. Evidence: `apps/web/test/human-action-notice.test.tsx` (4 cases,
      including the no-page kind and the unreachable-browser refusal).
- [!] Unverified live: no run has written a real marker and no click has opened a
      real page from the card. The browser a run reaches is this machine's automated
      Chrome (`127.0.0.1:9222`); the first live check is a browser-access lane on a
      page that requires a sign-in, then a Run after signing in.
- [x] Gate: `pnpm check` 120 files / 2,264 tests.

## A lane grants its own browser and skill access

- [x] Column policy gains `allow_browser`, `allow_skills` and `allowed_skills`: null
      inherits the executor profile, true grants on the lane, false withholds, and a
      named skill is itself a grant. The lane sits above the profile's defaults and
      below its explicit denials, so a research lane can browse where the profile
      grants no network, while a tool the profile names in `denied_tools` stays
      denied. Evidence: `packages/contracts/test/column.test.ts` (the defaults, the
      grant, and the refusal of a selection beside `allow_skills: false`);
      `apps/engine/test/providers/lane-access.test.ts` (four cases);
      `apps/engine/test/providers/tool-grant.test.ts` (six lane cases).
- [x] The skill list is crawled, not typed: `GET /api/skills` reads `SKILL.md`
      frontmatter under `~/.hermes/skills` and `~/.claude/skills`, bounded at 500
      skills and 16 KiB of head per file, read-only, deduplicated per source, and it
      never follows a symlink. The catalog is cached for five seconds.
      Evidence: `apps/engine/test/skills/catalog.test.ts` (eight cases, including the
      planted symlink, the absent root and the cached crawl);
      `apps/engine/test/http/skills.test.ts` (the route answers the crawl, and an
      unwired build answers none).
- [x] Each adapter carries the lane. Hermes derives the `browser` and `skills`
      toolsets (the ceiling's default is now `file,web,browser,skills`) and preloads
      `--skills <names>` on a session it starts, resolved against the crawl so a name
      this install lacks is left out; a resumed session resends nothing. Claude adds
      `WebFetch`/`WebSearch` and narrows `Skill` to `Skill(<name>)` per selected
      skill. Evidence: `apps/engine/test/providers/hermes-toolsets.test.ts` (four
      lane cases, including the refusal of a browser grant outside the ceiling);
      `apps/engine/test/providers/hermes-provider.test.ts` (`--skills` reaches argv;
      a resumed session omits it); `narrowSkillToolSpecs` cases in
      `lane-access.test.ts`.
- [x] The stage form offers all three controls plus the crawled list, filterable and
      one row per skill name with the adapters that carry it. Evidence:
      `apps/web/test/stage-settings.test.tsx` — "crawls the skills into a selection
      and saves the one ticked", "grants browser access to a lane", "names no skill
      when the lane refuses skills".
- [!] Unverified live: no run has exercised either grant against a real CLI. The
      Claude narrowing passes `Skill(<name>)` in `--allowedTools`, reasoned from the
      CLI's permission-rule shape rather than measured, so a run on a skill-granting
      lane is the first live check; and the contract's `browser` grant on Hermes
      depends on the CLI's `browser` toolset, which this engine now asks for but has
      not launched.
- [x] Gate: `pnpm check` 117 files / 2,239 tests, lint, format and typecheck clean.

## Creating a board in the installed app

- [x] The web proxy accepted only the dev port. `DEFAULT_ALLOWED_ORIGINS` named
      `:4318`, while the desktop shell serves the app on a free port, so every
      mutating request from the window answered `403 ORIGIN_REJECTED` — "Origin
      is not allowed" when creating a board. The proxy now also accepts an Origin
      that equals the Host it arrived on, which the loopback Host guard has
      already vetted, and `LOCAL_ORIGIN` still overrides both.
      Evidence: `apps/web/test/proxy-route.test.ts` (45 passed).

## Triage picks itself up

- [x] A card that lands in triage queues the specifier's run with nobody pressing
      Run: `startPickup` at the stage executor's orchestrator model, on creation and
      on a transition back into triage; null when nothing can be resolved.
      Evidence: `apps/engine/test/http/executor-configuration.test.ts`.
- [x] The pickup brief names the one move to propose and the card's own answer on
      splitting. Evidence: `packages/workflow/test/compile-brief.test.ts`.
- [x] Decomposition is tickable: column `allow_decompose`, node
      `allow_decompose_override`, migration `0010`, and
      `POST /api/nodes/:id/children` refusing what the tick does not cover.
      Evidence: engine "child creation" cases; `apps/web/e2e/decompose-grant.spec.ts`.
- [x] Gate: `pnpm check` 99 files / 2,026 tests, `pnpm e2e` 12 passed.

## A ready card starts itself

- [x] A card that lands in a lane that runs is started by the engine: `startAutomatic`
      queues its executor's run on creation and on every move into ready. The Run
      button stays as the on-demand door.
- [x] It refuses the two cases a person would: a card blocked by an unsatisfied
      `blocks` source or a blocking cycle, and a card with no resolvable executor.
- [x] A card that finishes re-asks the cards it blocks in the same pass, so
      "auto unless blocked" does not mean "auto unless it was ever blocked".
      Evidence: `apps/engine/test/http/executor-configuration.test.ts` ("automatic
      start": ready starts, blocked stays still, unblock starts on the blocker's Done).
- [x] Gate: `pnpm check` 99 files / 2,028 tests.

## Choosing a model

- [x] The profile form finds the models itself: opening it asks the engine once and
      offers what this machine can run as one toggle per model, grouped by provider.
      The id box is gone; a model the search missed is added by name.
- [x] Effort belongs to the role that runs it — Worker, Orchestrator, Reviewer each
      carry their own level (`role_efforts`), above the model's own and the
      profile's. The per-model effort grid is gone.
- [x] The three role columns shrink instead of overflowing the dialog, and the
      provider label ellipses before the model name does.

- [x] A model is chosen by a picker that groups by provider and filters on either
      the name or the provider: the native select could render one string per
      option, which is how `deepseek-v4.1-flash` and `deepseek-v4.1-flash:1017`
      looked like the same thing.
- [x] The readable name comes first, the exact id sits under it; a provider the
      engine recorded is stored per model (`provider`), and a profile that predates
      it falls back to the profile's own name.
- [x] Evidence: `apps/web/test/model-picker.test.tsx` (five cases), plus the
      profile form and detection suites.

## Working a card in the app

- [x] Drag starts anywhere on a card, not only on the grip; the sensor's 6px
      distance keeps a click a click, and the grip stays the keyboard target.
- [x] A stage that names no default says which board profile it falls back to,
      and the card and inspector resolve node, then stage, then board — the same
      order the engine uses. Evidence: `apps/web/test/node-run-view.test.ts`.
- [x] Clamped card and header text carries its full value in a title.
- [x] A detected model names its provider: an endpoint's host, a catalog's
      provider. Evidence: `apps/engine/test/http/platforms.test.ts`.
- [x] Effort is per model. `effortForModel` is the one reader both adapters use,
      and the form sets a level per id. Evidence:
      `packages/contracts/test/provider.test.ts`, `apps/web/test/settings-detection.test.tsx`.
- [x] Gate: `pnpm check` 99 files / 2,013 tests passed.

## A run's output and the epic review board

- [x] A run's files become graph artifacts. The settle path scans
      `<workspace>/artifacts` — on failure too, since the review run that died on
      provider output had already written its deliverable — bounded to 50 files,
      3 levels and 2 MiB each; a name a retry rewrote is updated in place and the
      last run to write it owns the row. Evidence:
      `apps/engine/src/runtime/artifacts.ts`, `apps/engine/test/http/artifacts.test.ts`
      ("registers the files a run left in its artifacts directory", "updates a name a
      retry rewrote instead of colliding with it", "registers nothing when the run
      wrote nothing").
- [x] The task has an Output view: every run of the node with the answer it ended
      on, titled by the stage it ran in, with a verdict a reader acts on (done /
      stopped / cancelled) and the reason a failed run stopped, plus the files it
      left — clicking one fetches its text and shows it in place. Evidence:
      `GET /api/nodes/:id/output`, `GET /api/artifacts/:id/content`,
      `apps/web/src/components/node-output-panel.tsx`,
      `apps/web/test/node-output-panel.test.tsx`; `docs/ux-acceptance-walk.md` row
      "A task states what each run answered, and opens the file it left" (pass).
      A completed run's answer is its recorded summary; a run that stopped short
      hands over the final text it published, which is what the 24,730-char review
      produced when it hit the turn budget.
- [x] Column policy gains `advance_on_complete`: the workflow state a completed run
      moves the card to. The contract refuses a successor the lane's `allowed_to`
      does not carry, so a policy cannot describe a move the transition rules would
      reject; the engine applies it before settlement (a transition is recorded
      against a live run) and records it as the board's decision —
      `actor_type engine`, `actor_id column_policy` — not the model's. The stage form
      offers it as a select of the states that lane may move to. Evidence:
      `packages/contracts/test/column.test.ts`, `apps/engine/test/runtime-supervisor.test.ts`
      ("moves a finished card to the state its lane names"),
      `apps/web/src/components/stage-settings.tsx`.
- [x] The brief says where a deliverable goes. Run 12 answered with a filesystem
      path and filed `acli.err`, `adf.py`, `fetch.err` and two raw JSON dumps beside
      the review; the workspace section now states that deliverables go in
      `artifacts/`, that the engine shows each file on the task by name with its
      text, and that scratch files stay out. Evidence:
      `packages/workflow/test/compile-brief.test.ts`.
- [x] EPIC REVIEW board reconfigured: Intake → Ready → Running → Decision → Done →
      Archived; Intake, Ready and Running advance to Decision on completion; Decision
      is `human_required` with no required artifacts (the code-review template's
      `diff_summary`/`test_result` is gone). Evidence: live run 12 on the installed
      build — the node read `review` afterwards with a transitions row
      `triage → review`, `actor_id column_policy`, and ten artifacts registered,
      `REVIEW-PROJ-489.txt` 31,187 B among them; run 13 (reviewer) registered
      `REVIEW-DECISION-PROJ-489.txt` 8,739 B whose text reads "DECISION: DONE …
      Proposal: advance review -> done. Approval is human (approval_policy
      human_required); this record is a proposal, not a transition."
- [x] Gate: `pnpm check` 102 files / 2,056 tests passed; `pnpm walk:ux` 25 pass,
      2 `live`, no `file-level` row.

## The ask carries the screenshots a person actually pastes

- [x] The contract allowed four six-megabyte images, and neither wall let them through: the engine's JSON
      body limit is 1 MiB and the web proxy capped bodies at 1,000,000 bytes, so a 2 MB phone screenshot was
      refused with 413 before the contract could name its own bound. The ask route now carries a limit sized
      for four images as base64, the proxy applies that limit to that path only, and every other route keeps
      the small limit. Found while writing the attachments down in `docs/api-contract.md`, which is the reason
      the document pass came before the fix.
      Evidence: `apps/engine/test/http/questions.test.ts` — "takes a screenshot larger than the engine's small
      JSON body limit"; `apps/web/test/proxy-route.test.ts` — "lets an ask carry a screenshot larger than the
      small JSON cap". Live on the installed build: a 2,000,000-byte attachment accepted by the engine, and a
      2,700,008-byte one accepted through the app's own proxy (`127.0.0.1:49235` → engine `127.0.0.1:49234`),
      each on a throwaway card that was purged after.

## Documents say what this checkout is

- [x] The status lines still described phases 1–2 at `8aaeb29` and a branch that no longer exists, and three
      documents said the Playwright suite had never run. Every document now states the phases that exist, the
      gates that ran, and the routes, events and fields the code carries: `README.md`, `AI_GUARDRAILS.md`,
      `MASTER_PLAN.md`, `AGENTS.md` (with operator approval), `PROGRESS.md`, `docs/api-contract.md`,
      `docs/event-contract.md`, `docs/workflow-contract.md`, `docs/domain-model.md`, `docs/runbook.md`,
      `docs/open-questions.md`, `docs/backlog.md`, `docs/roadmap.md`, `docs/product-requirements.md`,
      `docs/testing-strategy.md`, `apps/desktop/README.md`. `docs/open-questions.md` now records nine settled
      decisions with the surface that answers each and one that stays open: workspace retention.

## A finished run at an approval lane leaves a note, not a stuck card

- [x] A lane may name the state a finished card advances to, and the engine moves it there — unless that
      lane asks a person, in which case the engine stops, correctly, because entering it would be the
      approval the policy exists to require. It stopped silently: the card showed "completed" in Intake
      with no word about why nothing happened, which reads as a card that is stuck forever. The engine now
      writes `advance_pending` on the node when it declines — the run, the lane the card is in, the lane
      waiting — and the card shows "ready for Decision" until the person moves it. The note is dropped as
      soon as the card's lane changes or another run becomes the latest one.
      Evidence: `apps/engine/test/runtime-supervisor.test.ts` — "stops a finished card at a lane that asks a
      person" now asserts the note on the node; `apps/web/test/run-affordance.test.tsx` — "says which lane a
      finished run could not enter without a person" and "drops that note once the card is no longer in the
      lane it was written for".

## A screenshot can be attached to a question

- [x] A question was text. The card's defect is usually a screenshot, and the only way to ask about one
      was to describe it. The ask box now takes a file pasted or dropped into it — up to four images, 6 MB
      each, png/jpeg/webp/gif — shows them as chips that can be removed, and sends them with the question.
      The engine writes each file into the question's own directory (`questions/<qid>/attachments/<name>`)
      and keeps what it was on the row (`node_questions.attachments_json`, migration 0022), so the answer
      can be read against the picture a day later.
- [x] Whether the model sees it depends on the answerer, and the snapshot says which: a Claude question run
      carries the image as an image block in the same message as the text, so "what is wrong here" means
      something; a Hermes question run is handed no image at all and the snapshot tells it not to describe
      a picture it was never shown, pointing at a run instead.
      Evidence: `apps/engine/test/providers/claude-provider.test.ts` — "sends the image beside the text, in
      the one message the CLI reads"; `apps/engine/test/questions/prompt.test.ts` — the two visibility
      cases; `apps/engine/test/http/questions.test.ts` — the file lands on disk and the row keeps it, a
      non-image is refused; `apps/web/test/node-question-panel.test.tsx` — a dropped file reaches the ask.

## The ask says what it cannot see, and hands over when it cannot answer

- [x] A question is answered over a snapshot with no tools, and the prompt let it discover that limit
      question by question: asked for a pull request behind a commit, it said "the snapshot has no PR"
      and then said the same thing again when asked to give the link. The prompt now names the limit up
      front — no repository, no git history, no pull request, no network, no shell — asks for one sentence
      naming which of those is missing, and says a run on this card can go and find it.
- [x] The panel carries "Answer with a run" under each settled question, and the hand-off is one engine
      call — `POST /api/nodes/:id/questions/:qid/escalate` — so it cannot half-happen. The engine writes
      the question into the card's requests (a run reads those; a run started without one would not know
      what it was started for), queues the run through the same path a manual start takes, and stamps
      `node_questions.escalated_run_id` so the row says where the answer went — the panel reads "handed to
      run 52: the thread and the files above carry its answer" rather than duplicating it. A question still
      being answered is refused with `409 QUESTION_OPEN`, because the runner owns that row. Migration
      `0021_node_questions_escalated_run_id`.
      Evidence: `apps/engine/test/questions/prompt.test.ts` — "frames the answer as read by nobody but the
      asker" (asserts the named limits and the run sentence); `apps/web/test/node-question-panel.test.tsx`
      — "says plainly what a question can see, and points past it", "takes a question the snapshot could
      not answer to a run".

## A run's files leave the card as one archive

- [x] The Files tab grouped a card's files by the run that wrote each copy, and the only way out of
      it was a per-file download in the preview bar, which read as a stray button beside Copy. A run's
      files are read together — its report, its probes, its decision — so the group row now carries one
      `Download run` link, and `GET /api/runs/:id/artifacts/download` returns them as
      `run-<id>-artifacts.zip`, each file under `run-<id>/<name>`. The archive is stored, not deflated:
      a handful of text files buys nothing from compression, and a stored archive is what makes the
      writer testable without a zip dependency. Files no longer on disk are left out rather than
      failing the archive, and a run with nothing left answers `410 ARTIFACT_UNAVAILABLE`.
      Evidence: `apps/engine/test/zip.test.ts` — three cases parsing the end record, the central
      directory and each local header; `apps/engine/test/http/artifacts.test.ts` — "hands over a whole
      run as one archive, named for the run" and "answers 404 for a run the board does not know";
      checked against the system `unzip`: run 51's archive listed six files and two extracted copies
      were byte-identical to the files on disk.
- [x] The single-file route (`GET /api/artifacts/:id/download`, `…/artifact-versions/:id/download`)
      stays for a caller that wants one file by id; the button that carried it is gone from the preview
      bar, because a download belongs to the run that produced the set rather than to the document a
      reader happens to be looking at.

## A card can be deleted for good, not only archived

- [x] Archiving is where finished work rests, and it was the only removal the product offered —
      so a card that should never have existed (a duplicate, a probe) had to sit in the same lane
      as the work that was done. `POST /api/nodes/:id/purge` deletes it for good: the row is marked
      `deleted_at`, every read filters it out (snapshot, board listing, placement count, direct node
      read), and the event log carries `node.deleted` so a screen showing the card reloads. The
      trail stays — a run's record outlives the card it ran for — and a card whose run is queued,
      starting or running is refused with `409 RUN_ACTIVE` until that run settles. The card's own
      delete dialog offers "Delete permanently" beside the existing archive, worded for a card that
      should never have existed rather than work that was finished.
      Evidence: `apps/engine/test/http/board-editing.test.ts` — three cases; the first fails with the
      card still on the board when the `deleted_at` filter is removed from `listWorkNodes`.
      Migration `0020_nodes_deleted_at`; the column is a tombstone, not a state, so the archived lane
      keeps meaning what it says.

## A question reads the files a run left

- [x] A question is answered over a snapshot, and that snapshot listed the latest run's files as
      `name (size bytes)` and nothing else. The answering process has no tools, so "is the issue
      workzone or HR?" came back as "the snapshot has no content from those files" — the files
      themselves were on disk, 16 KB and 23 KB of them. The snapshot now carries each file's text,
      clipped to 12,000 characters per file and 36,000 across the set, with the clip and any file it
      could not read named in place.
      Evidence: `apps/engine/test/questions/prompt.test.ts` — "carries the card as it stands and what
      the latest run concluded", "clips a file to the question's share and says where it stopped",
      "names a file it could not read instead of showing nothing".

## A lane advances to its next state, and only where nobody is asked

- [x] The engine advances a finished card to the state its lane names, but it stopped short of the
      promise in its own comment: it never checked whether the lane it was entering demands approval, so
      a lane with `reviewer_required` or `human_required` would have been entered by the engine — the
      approval those policies exist to require, skipped. Entry is now the engine's only into a lane with
      `approval_policy: none`; a conditional approval is treated as demanding one, because the engine has
      no facts to answer it with.
      Evidence: `apps/engine/test/runtime-supervisor.test.ts` — "stops a finished card at a lane that
      asks a person" (it fails with the card in `ready` when the guard is removed).
- [x] The Bug triage board now advances by itself at each step that has no person in it:
      Intake → Verify (`ready`), Verify → Reproduce (`running`), Reproduce → Cause (`review`). Cause
      stops the chain: leaving it needs the person's recorded decision (`review_decision_recorded`), and
      Closed demands a human, so the engine cannot enter either on its own.

## Readiness says the engine can create a workspace, so a card can leave Intake

- [x] The HTTP server built every graph snapshot with the default `can_create_workspace: false`, while
      the supervisor provisions a workspace for every run. Readiness therefore reported every card as
      "no workspace is available and workspace creation is disabled", and a person's move out of Intake
      into a lane that runs answered `GRAPH_NOT_READY` — the card stayed where it was, however complete
      its run was. The snapshot now carries the capability the engine actually has.
      Evidence: `apps/engine/test/http/executor-configuration.test.ts` — "lets a person move a card out of
      Intake into a lane that runs" (it answers `GRAPH_NOT_READY` when the flag is removed);
      `apps/engine/test/http/server.test.ts` — the unblocked card now reads `ready: true`.
- [x] Nothing moves a card when a run completes on a lane that names no successor: `advance_on_complete`
      is null on every lane of every shipped template, and a run has no channel to submit a proposal of
      its own — the pickup brief asks the model to "propose the one move that follows", and that proposal
      is prose. Intake on the hand-built Bug triage board now names `ready`, so a completed intake lands
      in Verify by the board's own rule.

## Archiving puts the card where it says it is, and a dropped card cannot run

- [x] Archiving set `workflow_state` to archived and left `stage_node_id` on the lane the card
      came from, and the board draws cards by their stage — so an archived card stayed in Intake,
      the delete looked like it did nothing, and pressing it again wrote another archive event
      (five on one card). The write path now moves the card to its board's archived lane, and
      migration 0019 puts the rows already archived onto that lane.
      Evidence: `apps/engine/test/http/board-editing.test.ts` — "moves an archived card into the
      board's archived lane".
- [x] Pressing Run on an archived card answered 500 INTERNAL_ERROR. The stack, once the 500 log
      carried it, was `parkInReady` → `recordTransition`: the card's origin state was `archived`,
      the lane allowed Ready, and the run was still `queued`, which the transition guard read as
      "not active". A run that has not ended may now record where it parks (only a settled run is
      refused), and an archived card is refused before anything is queued: 409 `NODE_ARCHIVED`.
      Evidence: `apps/engine/test/runs-repository.test.ts` — "records where a queued run will
      park", "records where a starting run will park", and the settled-run refusal;
      `apps/engine/test/http/executor-configuration.test.ts` — "parks a manually started run in
      Ready instead of failing it", "refuses to run an archived card and names the way back".
- [x] A 500 now logs its cause with the code, so the next one is diagnosable from the log alone
      (`apps/engine/src/http/errors.ts`).

## Decomposition has three levels, like the executor default

- [x] The grant was two levels — the card's override and its stage's policy — and the board was not
      one of them: `effectiveAllowDecompose(node, column)` never received a board, and a board row
      carried no policy at all, only default executor and reviewer ids. The stage half was also
      unreachable from the screen, so a lane could only be granted splitting through the API.
      It now resolves card → stage → board, with a stage left at `null` inheriting the board
      (`packages/workflow/src/compile-brief.ts`; `apps/engine/migrations/0018_board_allow_decompose.sql`).
      Evidence: `apps/engine/test/http/executor-configuration.test.ts` — "creates a child when only
      the board allows splitting" (mutation-checked: without the board argument it is a 409),
      "refuses a child when the card overrides the board off"; `packages/workflow/test/compile-brief.test.ts`
      — "reads the card before its stage and the stage before the board".
- [x] Both missing controls exist: "Cards may be split into children" in This board settings, and a
      three-way "Decomposition" select per lane (Inherit from the board / Allowed / Forbidden), the
      same wording the card already used. The card's "may split" chip resolves through all three.
      Evidence: `apps/web/test/settings-dialog.test.tsx` — "turns splitting on for the whole board";
      `apps/web/test/stage-settings.test.tsx` — "lets the lane decide splitting, or leave it to the
      board", "hands a lane back to the board's answer".

## Files read in their own tab, and a request that survives the tabs

- [x] The files moved out of Output into an `Artifacts` tab. Output answers "what did each
      run say", which is read in a glance; a file is read at length, and eleven answers above
      a review is the wrong place to read one. `NodeArtifactsPanel` owns the grouped list, the
      preview and the quote, and the panel split left both surfaces reading the same rows.
      Evidence: `apps/web/test/node-artifacts-panel.test.tsx` — "opens a file's text without
      leaving the task", "groups the copies by the run that wrote them, newest run open first",
      "opens the copy from the run that wrote it, not the newest bytes";
      `apps/web/test/node-workspace.test.tsx` — "reads a file in its own tab, apart from the
      run answers".
- [x] A quote is now the passage the reader highlighted, not the whole file. The selection is
      captured on mouse-up inside the preview — a click on the button collapses a live
      selection — and the file's whole text is quoted as its path instead, so a long review
      never lands in a request as prose. `/api/nodes/:id/output` carries the copy's own
      `path` for that. Evidence: `apps/web/test/artifact-preview.test.tsx` — "offers nothing
      to quote until something is selected", "quotes the file's path instead of pasting the
      whole file"; "quotes a path from the file it was opened from"; engine
      `apps/engine/test/http/artifacts.test.ts` asserts the payload's `path`.
- [x] Quoting happens in a box, not straight into the request: the passage is seeded into a
      composer under the file, Enter adds it to the request and Escape drops it, so a quote
      can carry the sentence it is there for. Adding one no longer switches tabs — quoting is
      reading, and the reader keeps the page they were on, with a line saying where the quote
      went. Evidence: `apps/web/test/artifact-preview.test.tsx` — "opens a box on the
      selection and adds it to the request on Enter", "closes the box on Escape without
      quoting", "keeps a newline in the box until the quote is added";
      `apps/web/test/node-workspace.test.tsx` — "keeps the reader in the file while a quote is
      added to the request".
- [x] The request being written is controlled by the workspace, not by the thread panel.
      A tab switch unmounts that panel, so a draft held there was thrown away by looking at
      the Overview: the text now survives, and a quote is appended to the same draft from
      whichever tab took it. Evidence: `apps/web/test/node-workspace.test.tsx` "keeps a
      request that was typed while another tab was open" — it fails when the panel keeps its
      own state, checked by re-introducing that state for one run.

## The stage canvas draws the moves the board allows

- [x] The stage canvas drew one straight chain down the `order` field — a board with
      stages could only ever move forward. Every transition the lanes already declare is
      drawn now: a lane's `allowed_from` and its neighbour's `allowed_to` name the same
      move, so the two declarations collapse into one line, a lane that accepts its own
      state draws no line, and a board whose lanes declare nothing still gets its
      sequence. Evidence: `apps/web/test/stage-graph.test.ts` — "draws the moves the
      lanes allow, not only the sequence", "draws a move both lanes declare once",
      "never draws a move of a lane into itself", "draws the sequence when no lane
      declares a transition".
- [x] The layout is chosen so the three kinds of move never share a lane of travel: up to
      eight stages sit on one row, where a step is a short horizontal line, a skip arcs
      under the row and a return arcs over it. Longer boards keep the serpentine so the
      sequence still fits. Returns are dashed — board traffic, not an error. Evidence:
      "lays a short board out as one row, where a return has room to arc", "sends a
      return over the row and a skip under it".
- [x] The end-to-end canvas test asserted the edge set equalled the stage chain, which was
      the proxy for "a work-node dependency is drawn nowhere". It asserts what that
      intent needs instead: every edge's endpoints are stages. `apps/web/e2e/stage-canvas.spec.ts`
      "draws no card and no edge for a work node's dependency" passes on a board whose
      lanes declare transitions.

## A person's drag is the person's move

- [x] Dragging a card to Done was refused with `RUN_OWNERSHIP_MISMATCH` on every card whose
      run had finished. The drag is a transition proposal naming `node.last_run_id`, and
      validation required that run to be *active* — a rule meant for a run proposing its own
      move, applied to the person at the board. `validateTransition` takes an `actor`
      (`"run"` by default), and the HTTP route passes `"human"`: the lane policy, WIP limit,
      criteria and approvals still decide, and the run the proposal names is the evidence
      behind the move rather than a live owner. `recordTransition` accepts a settled run for
      a human actor for the same reason. Evidence:
      `apps/engine/test/http/server.test.ts` — "accepts the move after the card's run has
      settled" (500 `Run 1 must have an active status to record a transition.` before),
      "records the person as the actor of the move" (row reads `human`/`human`).
- [x] The route supplied `facts: new Map()`, so an exit criterion naming a fact could never
      be met: a Decision card could not leave for Done at all. The facts now come from what
      the card holds — `review_decision_recorded` is the run's answer in the thread,
      `completion_evidence_recorded` is an available artifact. Evidence:
      `apps/engine/test/http/server.test.ts` — "counts the run's answer as the recorded
      decision a lane asks for" (`EXIT_CRITERION_UNMET` when the facts map is emptied).
- [x] A lane whose approval policy is `human_required` now takes the person's own move as
      the approval: the route attaches `approval_request: {approver: "human"}` when the
      proposal carries none. `reviewer_required` still demands a reviewer's request, and
      conditional policy still demands its fact.
- [x] The dragged card was translated inside its lane, and a lane scrolls, so the box clipped
      it and the next column painted over it — the card vanished under the board while it
      was carried. The card is drawn by `DragOverlay` outside every lane now, and the copy in
      the lane fades to a placeholder; the face is one `CardFace` used by both, so what is
      carried is the card that was picked up. This one is verified by construction and
      inspection: jsdom cannot reproduce paint or clipping, so no unit test claims it.

## A lane the engine moves shows on the board without a refresh

- [x] A run that starts from a lane allowing Running moves the card there, and a settled run
      moves it back; both publish `node.transition_accepted`, which the board's refresh set
      did not carry. The card kept the lane it left until someone pressed refresh — the move
      was in the database the whole time. `node.transition_accepted` is now a board-state
      frame, so every engine-driven move (entering Running, returning to the origin lane,
      `advance_on_complete`) lands on the board as it happens. Evidence:
      `apps/web/test/board-stream.test.ts` — "asks the board to refresh when a run moves the
      card to another lane" (false before, true after).

## A file reads as a document, and the thread counts what it means

- [x] The thread's badge read "6 waiting for the next run" on a card with six answers and
      nothing pending: `waiting` filtered on `delivered()` alone, so an agent's answer —
      which no run ever "reads" — counted as a waiting request. Only requests count now, and
      the label says what it does: "Next run receives N". Evidence:
      `apps/web/test/node-thread-panel.test.tsx` — "counts the requests the next run will
      receive, not the answers" and "shows no badge when every request has been read".
      Measured on the live data first: 6 human entries, 6 agent entries, 0 unread human
      entries, which is exactly the badge counting the wrong kind.
- [x] A file preview was one `<pre>` of raw bytes. It now renders by extension: Markdown as
      structure (headings, list items, block quotes, fenced code), JSON reprinted with two
      spaces, everything else as it is. Copy writes exactly what is shown; "Quote in a
      request" hands the selection — or the whole copy — to the card's composer as
      `> from <file>`, switching to Thread with the draft filled and nothing sent. The
      renderer builds elements and never HTML, so a tag inside a model's file is text.
      Evidence: `apps/web/test/artifact-preview.test.tsx` — "reprints a JSON file with
      indentation instead of one long line", "renders a markdown file's headings and list
      items as elements", "keeps markdown that contains a tag as text, never as markup",
      "copies the shown text and says so", "hands the copy to a request, labelled with the
      file it came from"; `apps/web/test/node-output-panel.test.tsx` — "hands a quoted copy
      to the workspace, so it can become a request"; `apps/web/test/node-thread-panel.test.tsx`
      — "opens the composer with a quoted copy already in it".

Reviewing an artifact (marking it reviewed, or asking a reviewer run about one) is not built:
a quote is a request, and a run that reviews is the existing review path, so the honest
surface for now is the quote.

## A review run shows as running, and the thread accounts for every run

Three things a reader of a Decision card could not tell apart, fixed together.

- [x] A review run started life with no lane, so the card it was reviewing stayed in
      Decision with a `running` badge and a live run beside it. `planReviewRun` now records
      the lane it was planned in (`origin_state`), which is the field `enterRunning` reads:
      the card enters Running while the reviewer executes and returns to Decision when it
      settles, exactly as a hand-started follow-up does. Evidence:
      `apps/engine/test/runtime-supervisor.test.ts` — "starts the review run from the lane it
      was planned in, so the card shows it running" (asserts `origin_state === "review"`;
      deleting the line makes it fail with `expected null to be 'review'`).
- [x] Files in the output panel read as one row per name with a chip per run, so four
      rewrites of the same name looked like four equal copies. They are now grouped by the
      run that wrote them, newest run open and the older runs folded, and each row opens
      that run's own copy. Evidence: `apps/web/test/node-output-panel.test.tsx` — "groups
      the copies by the run that wrote them, newest run open first" (asserts the newest
      `<details>` is open and the older is not) and "opens the copy from the run that
      wrote it, not the newest bytes".
- [x] A run that ends without answering left the thread at the request, so a card whose
      reviewer died looked like it was still thinking. The engine now writes its own entry —
      `author: engine`, `kind: notice` — naming the run and the reason, once per run; the
      thread renders it as "run #24 ended without an answer" and never as the model's words.
      Migration `0017_comment_author_engine` widens the author check (SQLite cannot widen a
      CHECK in place, so the table is rebuilt with its indexes, triggers and rows). Evidence:
      `apps/engine/test/runtime-supervisor.test.ts` — "puts a card back in the lane a
      reclaimed run came from" (a reclaimed run's card returns to Decision, the thread holds
      one engine notice, and `pending` stays empty so the notice is never briefed to the next
      run); `apps/web/test/node-thread-panel.test.tsx` — "says when the engine ended a run
      without an answer".

The recovery half of that last case is exercised against a fabricated lease, not a live
engine restart: no restart has yet happened while a run was mid-flight in this data root, so
the end-to-end path is unverified beyond the unit test.

A note on how the strand was found, because it nearly became a wrong fix: `sqlite3
-readonly` against the desktop database reads a stale snapshot while the app's engine holds
a large WAL, and a recovery probe run against a copied database writes its own reclaim
events into that copy. Both made a healthy card look stranded. Every claim above was taken
from `.backup` snapshots of the live database, queried after the app's engine had written
them, and cross-checked against the run's own events.

## The review's four high findings, fixed

A double review of the question, thread and version work found four defects the green
suite did not cover, because no test drove the shapes production actually produces.

- [x] A question on a Claude card failed before a turn: the factory passed an empty tool
      list and the provider's constructor refuses exactly that. The provider now has an
      explicit tool-less mode (`allowNoTools`) and omits `--allowedTools` entirely rather
      than passing an empty string; a run still refuses an empty list. Evidence:
      `apps/engine/test/providers/claude-provider.test.ts` ("is given no tool flag at all,
      because it must not reach a file", "still refuses an empty tool list when the caller
      did not allow it"); `apps/engine/test/providers/claude-factory.test.ts` ("is built
      with no tools at all, which a run may never ask for"). Verified live against the
      installed CLI: one question through `createClaudeQuestionProvider` produced a
      terminal record — output `2 + 2 = 4.` — with ten outputs and no error.
- [x] A version row pointed at the run's file, and every run of a card writes into the
      same workspace, so an "earlier copy" served the newest bytes. Registration now
      copies the file to `<versionsRoot>/<node>/run-<id>/<name>`, and the copy, the
      artifact row and the version row commit in one transaction. Evidence:
      `apps/engine/test/http/artifacts.test.ts` ("keeps the earlier copy readable when a
      later run rewrites the same file") drives one workspace, two runs, and asserts the
      older version serves the older text.
- [x] A question had no lease and no recovery: a crash left a queued/running row that the
      partial unique index turned into a permanent refusal. Boot now releases them
      (`abandonOpen`, code `QUESTION_ABANDONED`, announced on the stream), the cancel route
      settles the row even when no answer is in flight, and the panel has a Stop control.
      Evidence: `apps/engine/test/questions/isolation.test.ts` ("releases the rows a stopped
      engine left open, so the card can be asked again");
      `apps/engine/test/http/questions.test.ts` ("stops a question even when no answer is in
      flight, so the card is usable again");
      `apps/web/test/node-question-panel.test.tsx` ("ends the row and says so, so the card
      can be asked again").
- [x] Settlement was not single-shot: the row update had no status predicate and the
      announcement ran inside the failure classifier, so a failing event write relabelled
      an answer as failed. The update now matches only queued/running rows, `settle` announces
      only when a row actually changed, the announcement is guarded, the started task has a
      `catch`, and executor resolution sits inside the try. Evidence:
      `apps/engine/test/questions/isolation.test.ts` ("does not relabel an answer when a
      later write arrives"); `apps/engine/test/http/questions.test.ts` ("keeps an answer
      answered when announcing it fails").

The remaining findings were hygiene and are applied in the same wave: one usage fold
(`runtime/usage.ts`) shared by a run and a question; one terminal-summary rule
(`runtime/terminal-output.ts`); a token count is not an identifier (`tokenUsageSchema`,
so a zero-token record no longer breaks the list); one content-route helper and one
media-type predicate; a contract type for a version (`artifactVersionSchema`); a `kind` on
a comment so the engine and the thread read the same field; the preview bounded at the
read; the unread `card.md` write deleted; the dead version literal deleted; the board's
listener loop iterating a snapshot with a guard per listener.

Recorded, not fixed: `questionRun` still fabricates a `Run` with `id: 1` for the provider
input. Narrowing that input is a cross-adapter contract change (both providers take `Run`
in their brief signature), so it belongs with the provider interface rather than this
wave; nothing persists the fabricated row, and the question's raw directory is now keyed by
the question id rather than by that number.

## A run's answer in the thread, and every version of a file

Two things a reader of the thread and of Output could not see: what the run concluded,
and which copy of a file it is looking at. The thread held requests only, so a card whose
run answered was a console away; Output listed one row per file name, so a run that
rewrote `REVIEW.txt` made the earlier copy unreachable through the API even though it was
still on disk in that run's workspace.

- [x] A completed run writes its answer into the card's thread as an agent entry naming
      the run (`node_comments.run_id`, migration `0015_comment_run_id`, unique per run so
      a re-settlement writes one entry). It is written in the settlement transaction.
      Evidence: `apps/engine/test/runtime-supervisor.test.ts` ("writes the run's answer
      into the card's thread, once"); `apps/engine/test/http/comments.test.ts` ("writes
      one entry per run, however many times settlement runs").
- [x] An answer is never a request: `pending()` reads `author = 'human'`, so a run's own
      conclusion cannot be quoted back to the next run as an instruction. Evidence:
      `apps/engine/test/http/comments.test.ts` ("never quotes a run's own answer back to
      the next run").
- [x] The thread shows it as "answer from run #N" beside the request that produced it.
      Evidence: `apps/web/test/node-thread-panel.test.tsx` ("sits beside the request it
      answered and says which run wrote it").
- [x] Every copy of a file is recorded (`artifact_versions`, migration
      `0016_artifact_versions`, one row per run and name) as the run settles, so a later
      run that rewrites a name no longer destroys the earlier copy's address. Evidence:
      `apps/engine/test/http/artifacts.test.ts` ("keeps the earlier copy readable when a
      later run rewrites the name").
- [x] `GET /api/nodes/:id/output` carries `versions` per artifact (id, run, version
      number, size) and `GET /api/artifact-versions/:id/content` reads one run's copy.
      The Output tab shows a chip per version (`v1 · #13`) and previews the one clicked.
      Evidence: `apps/web/test/node-output-panel.test.tsx` ("lists one chip per run that
      wrote the name, and opens the one clicked").
- [ ] Not done: the console's own per-turn view is unchanged; a version is a file, not a
      turn, and reading a run's intermediate steps still means the console.
- [x] Gate: `pnpm check` 110 files / 2,122 tests; `pnpm e2e` 12 passed.

## A question asked beside the card

The thread takes requests, which are instructions the next run carries. A question is
not an instruction: answering one must not change the card or what its next run is told,
and on the live card a 2,116-character question was posted into the thread and consumed
by run 18 as if it were a request. So a question lives in its own table with no brief
path at all, and the Ask box is the drawer that comment needed.

- [x] `node_questions` (migration `0014_node_questions`): id, node_id, body, status
      (queued/running/answered/failed/cancelled), answer, error, platform, model, usage,
      created_at, answered_at, with one open question per card enforced by a partial
      unique index. No foreign key to `nodes`, like comments.
- [x] `POST /api/nodes/:id/questions` answers 202 with the queued row and answers in the
      background; `GET /api/nodes/:id/questions` lists them; `POST /api/questions/:id/cancel`
      stops one. A second question while one is open is `409 QUESTION_OPEN`; an archived
      card is `409 NODE_ARCHIVED`; a blank body or a credential is `400`.
- [x] The prompt is a snapshot, not the brief: title, body, acceptance criteria, the
      latest run's outcome and usage, and the files that run left. The model is told the
      answer is read by the asker and nothing else, that it does not change the card, and
      to say so when the snapshot cannot answer.
- [x] Isolation is structural, not a rule to remember: `compileProviderBrief` has no
      question input. Evidence: `apps/engine/test/questions/isolation.test.ts` — a brief
      compiled while a question exists carries the request and not the question
      ("SECRET-SIDE-QUESTION" absent, no `## Questions`), and asking one adds no run row
      and no event.
- [x] Verified live on a copy of the live database, source-run engine with the real
      Hermes CLI: question `q_edae6277` went queued → running → answered in about 40 s,
      22,986 input / 287 output tokens, and answered accurately from the snapshot it was
      given (it named the R3 decision file the snapshot listed and said plainly that
      readiness could not be judged without reading it). `runs` stayed 17 and `events`
      stayed 3,342 across the question; the card stayed in `review`.
- [x] Verified live again for the stream: a client on `/api/events?after=<tail>` received
      `event: question.settled` with `{"question_id":"q_7443…","status":"answered"}`,
      `run_id: null`, node-scoped — and the row it pointed at carried 22,971 input /
      152 output tokens. The earlier live pass caught a real defect on the way: two
      questions in one engine shared a raw directory, so the second failed
      `invalid_raw_root`. Each question now writes under its own directory, and
      `apps/engine/test/questions/isolation.test.ts` ("gives each question its own raw
      directory") pins it.
- [x] A question grants no toolset at all: `HermesProvider` takes `allowNoToolsets`, so a
      question passes `--toolsets ""` while a run with an empty list stays refused.
      Evidence: `apps/engine/test/providers/hermes-provider.test.ts` ("passes an empty
      toolset only when the caller allowed no tools at all", "refuses an empty toolset for
      a run").
- [x] The Ask box sits under the thread: one question at a time, the answer with the model
      that gave it and its tokens, and a bounded wait (1 s, 130 attempts) because the
      answer arrives on the row rather than on a stream. Evidence:
      `apps/web/test/node-question-panel.test.tsx` (5 cases).
- [x] The answer streams: settling a question appends `question.settled`
      (`{question_id, status}`, node-scoped) and publishes it on the board stream, and the
      panel folds that frame and reads the row. The event carries no answer text — one
      copy of it, in the row. Evidence:
      `apps/engine/test/http/questions.test.ts` ("announces the answer on the board
      stream, and the row is what is read"); `apps/web/test/node-question-panel.test.tsx`
      ("asks, then reads the answer when the stream says it settled", "ignores a settled
      frame for another card"). The board context exposes `subscribe`, so a panel folds
      the stream it already has instead of opening a second connection.
- [ ] Not done: cancelling from the panel (the route exists; the button does not).
- [x] Gate: `pnpm check` 110 files / 2,113 tests; `pnpm e2e` 12 passed.

## The lane a follow-up runs in, and the reviewer the card names

A follow-up started on a card sitting in Decision ran there, so the board showed a
"running" chip on a card whose lane said Decision — and the same card said "no review
gate" while a reviewer ran, because that label read the node's own flag rather than the
reviewer the engine resolves.

- [x] A run records `origin_state`: the lane it was started from when that is not Ready
      or Running (migration `0013_run_origin_state`). A queued follow-up parks in Ready
      where the lane's policy allows it, moves into Running once the brief is compiled —
      the brief is built first, so the run is briefed on the lane it was queued in — and
      returns to its origin lane when it settles, completed, failed, or cancelled.
      Evidence: `apps/engine/test/runtime-supervisor.test.ts` ("shows the card in Running
      while the provider is executing", "carries a follow-up into Running and puts it
      back where it started", "leaves the card where it is when the lane does not name
      Running").
- [x] The card names the reviewer the engine actually resolves — node, then stage, then
      board — instead of reporting the node's `review_required` flag as "no review
      gate" while a reviewer runs. Evidence: `apps/web/test/run-affordance.test.tsx`
      ("names the reviewer that resolves even when the card's own flag is off", "says no
      reviewer is assigned when none resolves").
- [x] Decision's policy does not name Ready, so a queued follow-up on a Decision card
      keeps its place there until it executes: the move is policy-checked, not forced.
- [x] Gate: `pnpm check` 106 files / 2,093 tests; `pnpm e2e` 12 passed.

## A request is delivered when a run concludes

The first live follow-up exposed a defect the design had flagged as unverified: a
request was marked read when the brief was compiled, so a run the operator cancelled
took the request with it. On the real card, the request posted at 17:50:04 was read by
run 14 at 17:50:09 and consumed when run 14 was cancelled at 17:51:27; the operator had
to paste byte-identical text again at 23:20:08 (same 599 characters, six bullets).

- [x] A comment counts as pending until a run that read it **completed**. A read by a
      cancelled, failed, or reclaimed run leaves the request waiting and the next run
      picks it up. Evidence: `apps/engine/test/http/comments.test.ts` ("hands the
      request back when the run that read it was cancelled"), and
      `apps/engine/test/providers/request-brief.test.ts` ("carries a request again when
      the run that read it was cancelled").
- [x] The read follows the attempt that can still act on it: a cancelled run releases
      the read, the retry takes it over, and a completed run keeps it so a later run is
      not told again. A request held by a run still in flight stays with that run.
      Evidence: the same two files plus "holds a request still in flight for the run
      carrying it".
- [x] `read_by_run_status` joins the comment response, so the thread says "read by run
      #14 · cancelled — this waits for the next run" instead of crediting a run that
      produced nothing. Evidence: `apps/web/test/node-thread-panel.test.tsx` ("says a
      request was read by a run that never concluded, and keeps it waiting").
- [x] Verified on a copy of the live database with the fixed repository: the swallowed
      request (`cm_fa1a48b0…`, read by cancelled run 14) is pending again, the
      re-posted one (`cm_85137a0e…`, run 16 completed) is delivered, and a third
      (`cm_53516469…`, run 18 completed) is delivered.
- [x] Gate: `pnpm check` 106 files / 2,088 tests; `pnpm e2e` 12 passed.

## Interrupt is not a command

Pressing Interrupt crashed the panel with `undefined is not an object (evaluating
'n.command.id')`. The engine's answer for an interrupt is `{accepted: true, cancelled:
true}` — pinned by `apps/engine/test/http/server.test.ts` ("maps an interrupt to
cancellation without recording a command") — because an interrupt cancels the run and
stores no command row. The web client typed every command response as
`RunCommandAccepted` and read `command.id` off it.

- [x] `RunCancelled` is its own response type and `sendRunCommand` returns the union;
      the console presents an interrupt as "Interrupt sent · the run is stopping" and
      refreshes the board, while a steer keeps "Steer accepted as command #N ·
      awaiting executor" because a steer really is a stored command.
      Evidence: `apps/web/test/run-console.test.tsx` ("presents a sent interrupt as a
      cancellation, not as a stored command"). Gate: `pnpm check` 106 files / 2,084
      tests.

## A card's requests

Editing the goal to ask for a change rewrites the scope the earlier runs were given,
so the record of what was asked disappears. A request is now appended instead.

- [x] `node_comments` (append-only by trigger, no foreign key to `nodes` so the row
      outlives the card) and `comment_reads` (one row per comment: the first run whose
      brief carried it owns the read), migration `0012_node_comments`.
- [x] `POST /api/nodes/:id/comments` appends and returns 201; `GET` lists oldest first
      with `read_by_run_id`; an archived card answers 409 `NODE_ARCHIVED` because a
      request on it would wait forever; a blank body and a credential value are
      refused. Evidence: `apps/engine/test/http/comments.test.ts`, 6 cases.
- [x] The brief gains `## Requests from the operator` right after the node's body —
      the newest instruction next to the scope it changes — quoting each unread
      request's id, author, time, and text; nothing is emitted when nothing is unread.
      Evidence: `packages/workflow/test/compile-brief.test.ts` (2 cases),
      `apps/engine/test/providers/request-brief.test.ts` ("quotes the unread request,
      then never quotes it again").
- [x] A run started by hand now inherits the last completed run's conclusion. Run
      creation links nothing for a manual start, so without this a follow-up began as
      if the card had never run. Evidence: `apps/engine/test/providers/request-brief.test.ts`
      ("hands a hand-started run the conclusion of the last completed one").
- [x] A Thread tab: composer ("Send and run"), the requests newest-first with author,
      time, and either "read by run #N" or "waiting for the next run", and a notice
      that distinguishes "sent, run #N will read it" from "saved, run #N is already
      running, so this waits for the next one". Evidence:
      `apps/web/test/node-thread-panel.test.tsx`, 4 cases; live capture
      `ui-audit-after/21-thread-after-send.png`.
- [x] Adding a fourth tab exposed a fall-through: any tab that was not Overview or
      Output rendered the dependency form. Dependencies is now its own branch, with a
      case that fails if it comes back (`node-workspace.test.tsx`, "shows one tab's
      content at a time").
- [x] Verified against a copy of the live database with the engine's own compiler:
      the card's one pending request produced the requests section quoting
      `cm_3c862940… 2026-12-08T17:13:23.648Z by human: Also file the Jira key beside
      the review, and leave the .err files out.`, `## Prior run` reported `Run: 13`,
      and the comment was recorded as read by the run that compiled it. The provider
      process is the only part that run did not exercise.
- [x] Gate: `pnpm check` 106 files / 2,083 tests; `pnpm e2e` 12 passed; `pnpm walk:ux`
      34 pass, 2 `live`, no `file-level` row.

## UI audit and the fixes it produced

A read-only audit ran against the live board on the installed build: Chromium 140
headless at 1440×900, 1280×800 and 1024×768, over the real EPIC REVIEW board (6
lanes, 11 runs, 11 artifacts), with DOM geometry, computed colours and WCAG
contrast maths rather than impressions. Report and captures:
`~/.hermes/cache/scratch/ui-audit/AUDIT.md`. Two defects were P1
and both are fixed:

- [x] The task surface is a real dialog, not a modal-looking div. It carries
      `role="dialog"`, `aria-modal`, a name from the task title, moves focus to its
      first control on open, keeps Tab inside (eleven focusable controls wrap), and
      hands focus back to the card on close. Measured in a browser: after open
      `document.activeElement` is the close button inside the surface; after Escape
      it is the card. Evidence: `apps/web/test/node-workspace.test.tsx` ("announces
      itself as a dialog and holds focus inside it"), `apps/web/e2e`
      (`getByRole("dialog")` throughout).
- [x] Clicking a file shows the file. The preview scrolls itself into view; before
      this the click only changed the row's outline while the content rendered below
      the fold. Evidence: `apps/web/test/node-output-panel.test.tsx` ("opens a file's
      text without leaving the task"); browser capture
      `ui-audit-after/04-dialog-file-preview.png`.
- [x] A run is labelled with the lane it ran in. The output route reads each run's
      stage from the node's move timeline — the state at the run's start, or the state
      the first move left — instead of the node's current lane. Live check on the
      copy of the real database: runs 3–12 read `Intake`, run 13 (started after the
      card advanced) reads `Decision`. Evidence:
      `apps/engine/test/http/artifacts.test.ts` ("labels a run with the stage it ran
      in, not where the card sits now", "labels a run started after the card moved
      with the lane it moved to").
- [x] Older answers fold to one line. The newest run is open; the rest are a closed
      `<details>` with stage, run, attempt and verdict on the summary line. Evidence:
      `apps/web/test/node-output-panel.test.tsx` ("keeps an older answer folded until
      it is asked for").
- [x] The board says which side hides lanes. A width that overflows gets a fade on
      the hidden edge and a thin always-visible scrollbar; at 1440 the board hides
      748 px and at 1024 it hides 1,124 px. Evidence:
      `apps/web/test/board-view.test.tsx` ("says which side hides lanes, and stops
      once they are all in view"); `scrollEdges` in `board-view.tsx`.
- [x] A lane reports its cards' latest run, and failed attempts as history. "7
      failed" in red beside a completed card became "7 retries" in muted text.
      Evidence: `apps/web/test/view-model.test.ts` ("counts a card's latest run, not
      every attempt it ever had").
- [x] Save closes the form. It no longer sticks to the panel's bottom edge over the
      next field; it sits at the form's end behind a hairline. Measured: the bar's top
      moved from the scroller's bottom edge (808) to the form's end (1,067).
- [x] Lane guides appear in empty lanes only. The stage guide is the agent's
      instruction; above a card it was three clamped lines of policy prose, cut
      mid-sentence. Clamping now fades instead of slicing the line.
- [x] Collapsed rail keeps its icons only: "New board" moved into a span, so the
      64 px rail no longer wraps it under the icon.
- [x] Card body names the ticket ("JIRA · PROJ-489") instead of wrapping a raw
      address, and executor provenance reads "via Decision" with the sentence in its
      title. The sidebar's "No team features" is gone; "Local only" stays.
- [x] Retry reasons read as sentences ("the provider stopped") rather than engine
      identifiers ("provider_failed").
- [x] Zero-byte artifacts are stated once ("2 empty files: acli.err, fetch.err")
      instead of listed as rows worth opening.
- [x] Gate: `pnpm check` 102 files / 2,062 tests passed; `pnpm e2e` 12 passed;
      `pnpm walk:ux` 29 pass, 2 `live`, no `file-level` row.

Not changed, and why: the shared board template still requires `diff_summary` and
`test_result` on its Review column, which is code-review shape leaking into every new
board — that is a product decision about the template, not a defect in this board.

## One node kind

- [x] Collapse the five work-node types to one. `nodeTypeSchema` is `"task"`;
      the `type` column, both check constraints, and every read and write of it
      are gone, and `nodes_kind_check` now admits `stage` and `work` only.
      Evidence: `packages/contracts/test/node.test.ts`; `apps/engine/migrations/0009_one_node_kind.sql`,
      run against a copy of the live database (7 nodes, 0 edges) before commit.
- [x] Remove the `reviews` and `produces` edges. Review is `review_required`
      plus the node/stage/board reviewer; an artifact belongs to its node.
      `review_decisions` went with them — nothing in the engine ever wrote a
      row. Evidence: `packages/contracts/test/edge.test.ts`,
      `packages/graph/test/ready.test.ts`, `apps/engine/test/workflow-repository.test.ts`.
- [x] The UI stops asking: no type chip on the card, no type in the inspector
      header, no type picker in the insert dialog. Evidence:
      `apps/web/test/board-view.test.tsx`, `node-workspace.test.tsx`,
      `insert-between.test.tsx`.
- [x] Docs follow the model: `docs/domain-model.md` (kinds, edge table,
      reviewer order, readiness rules), `docs/workflow-contract.md`,
      `docs/worker-orchestrator.md`.
- [x] Gate: `pnpm check` 99 files / 2,005 tests passed; `pnpm build` passed;
      `pnpm e2e` 11 passed; `pnpm walk:ux` 24 pass and 2 `live` (the two dialog
      criteria run only under `pnpm live:dialog`).

## Status schema

- [x] complete and verified
- [~] in progress
- [ ] pending
- [!] blocked
- [-] removed or out of scope

## Phase 0 - Planning

- [x] Bootstrap the plan repository at `~/repos/work-graph`.
- [x] Define graph-native product concept and Kanban projection.
- [x] Define single-user, local-first scope.
- [x] Define Hermes-first and Claude-second adapter order.
- [x] Define worker, orchestrator, reviewer, and human roles.
- [x] Define typed graph nodes, edges, readiness, and invalidation.
- [x] Define custom column guide plus structured policy.
- [x] Define AI transition proposal and validation pipeline.
- [x] Define SSE event contract and replay behavior.
- [x] Define architecture, API, testing, security, and design-system plans.
- [x] Remove Hermes board import/export from the roadmap.
- [x] Record open questions and recommended defaults.
- [x] Create `AGENTS.md` after fresh approval.
- [x] Record per-node platform/model, separate reviewer, maximum visibility, retry, performance, and UX requirements.
- [x] Add canonical glossary and product requirements register.
- [x] Add the new non-negotiable rule summary and fix session numbering in `AGENTS.md`.
- [!] Add the explicit model-selection sentence and fix verification numbering in `docs/adapters/claude.md`; deferred protected-file cleanup.
- Requirements and retry/model behavior remain documented in `docs/product-requirements.md`, `MASTER_PLAN.md`, and the adapter's session-continuity section.

## Phase 1 - Graph and workflow core

- [x] Initialize pnpm workspace and TypeScript configuration.
- [x] Add SQLite schema and migrations.
- [x] Add per-node platform, model, reviewer, and retry policy fields.
- [x] Implement node and edge repositories.
- [x] Implement cycle validation and readiness.
- [x] Implement descendant invalidation.
- [x] Implement column policy and transition validation.
- [x] Implement reviewer separation and retry classification.
- [x] Add deterministic unit and integration tests.
- [x] Close whole-core spec and thermos review; finalize Phase 1 handoff.

Verified commits: `56d4495` contracts, `54b05f4` graph, `795d0be` workflow, `8c99b9e` persistence.

## Phase 2 - Board and graph projections

- [x] Scaffold Next.js application shell.
- [x] Implement design tokens and base components.
- [x] Implement authenticated engine HTTP boundary and loopback proxy.
- [x] Implement per-node platform/model and reviewer selectors.
- [x] Implement maximum-visibility cards and graph metadata.
- [x] Implement board view and drag interactions.
- [x] Implement graph view and automatic layout.
- [x] Implement shared node inspector.
- [x] Add Playwright coverage for board and graph consistency.
- [x] Add UI performance coverage for scoped live updates.

Verified commit: `8aaeb29`. Evidence: 34 files/1,260 tests, all package typechecks, lint, format, production build, two real Chromium specs, 10,000-node transform smoke, and clean gitleaks scan. `AGENTS.md` still carries the earlier Phase 1 status because its protected-file update timed out; no code blocker remains.

## Phase 3 - SSE and run supervisor

- [x] Implement durable event store and bus.
- [x] Implement SSE endpoint and replay.
- [x] Implement bounded queues and backpressure.
- [x] Implement database-backed queue and leases.
- [x] Implement run supervisor and recovery.
- [x] Implement retry engine and manual retry through run start.
- [x] Implement workspace lifecycle.
- [x] Add fake provider and failure-injection tests.
- [x] Add slow-consumer and backend performance tests.

Phase 3 evidence: `pnpm check` passed 41 files/1,334 tests with all package typechecks, lint, and formatting. `pnpm build` passed. Real Fastify SSE smoke exercised `run.queued -> run.started -> progress/deltas -> run.completed`, durable completion, lease cleanup, and contained workspace creation; SSE integration tests cover reconnect replay. Correctness/security review closed encoded-route auth bypass, stale lease writes, non-atomic run snapshots, mutable retry policy, cancellation validation, workspace escape, pre-commit broadcasts, unbounded recovery, provider output forgery, nonresponsive cancellation, activation rollback, and manual rerun lineage. Gitleaks and `git diff --check` passed.

Phase 3.1 thermos hardening: `aa1d094`. Provider output now requires current ownership, unexpired lease, and running status in the event-write transaction. Queue and run repository share one lifecycle table; manual start and retries share `RunCommandService`; SSE transport moved out of the broker; settlement uses an explicit phase and discriminated terminal command. Timeout cancellation releases capacity, invalid queued rows fail durably and rescan, and execution/settlement/shutdown failures reach the structured error sink. Closure review found four residual error/lifetime gaps; parent adjudication and regressions closed them. Final gate: 42 files/1,340 tests, all typechecks/lint/format, production build, source-only gitleaks, and diff check passed.

## Phase 4 - Hermes adapter

- [x] Verify supported Hermes streaming surface (v0.23.4 CLI help, source, and protocol fixtures; live smoke remains gated).
- [x] Implement profile and model discovery and capability detection.
- [x] Implement Hermes run client.
- [x] Normalize Hermes events.
- [x] Implement interrupt and resume or continuation behavior.
- [x] Run authorized bounded live smoke test — ran 2026-12-01 against Hermes v0.23.5 and passes (see the live-gate record below); the failures the first attempt found are fixed in `383c902`.

Post-remediation Phase 4 deterministic evidence: `pnpm check` passed 45 files / 1,400 tests with all workspace typechecks, lint, and formatting. `pnpm build` passed. Source-only gitleaks scanned ~1.54 MB with no leaks; `git diff --check` passed. The real Fastify/SSE integration exercised a generated fake Hermes executable through `run.queued -> run.started -> assistant deltas -> tool start/finish -> usage -> run.completed`, persisted the lease-owned session and full runtime identity, and kept raw JSONL outside the workspace. Focused regressions cover discovery failure, malformed/truncated/oversized streams, model/session mismatch, process termination, planted raw-file symlinks, stale snapshot/session writes, missing executor profiles, unconfigured-adapter fail-closed behavior, provider-rejected session clearing, two-retry cross-profile laundering, and changed-model retry without resume. Thermos closure review is complete by parent adjudication; no live Hermes provider process has run.

## Phase 5 - Unified nodes, stage projections, and session-grade runs

### Phase 5A - Unified node storage, stage creation, board rendering, and stage settings

- [x] Task 1: define `workflowNodeSchema`, `stageNodeSchema`, stage configuration, invariants, and ADR `0001-node-as-stage`.
- [x] Task 2: add `kind`, `stage_node_id`, `order`, and `stage_json` through additive migration `0002_node_stage`; add indexes and Drizzle snapshot/journal.
- [x] Task 3: deterministic column-to-stage backfill, id-collision map, policy-version remap, and abort-on-mismatch tests.
- [x] Task 4: canonical stage/work repository projection, transactional columns mirror, strict stage references, interstitial work, and current DTO adapters; committed as `a0247ce`.
- [x] Task 5: canonical stage creation, interstitial work creation, default stage ordering, placement-conflict rejection, and legacy column PATCH alias; committed as `e708f44`.
- [x] Task 6: canonical stage/work HTTP projection, stage-ordered board lanes, Between stages rail, and read-only interstitial inspector; committed as `f29f051`.
- [x] Task 7: stage settings, explicit add-stage, policy-version history, inherited executor provenance, and reload/error hardening; committed as `85a49f3`.
- [x] Task 8: role-aware stage/work workspace, inherited-policy disclosure, explicit override, interstitial read-only mode, and stage-retry inheritance; committed as `26b956f`.

Phase 5A evidence: focused stage/node/column contract suite passed 60 tests; the full contracts package passed 674 tests. Task 2 database coverage passed 13 tests, including a pre-0002 database with two nodes and a dependent edge: migration preserved both nodes, the edge, and a clean `foreign_key_check`. Task 3 committed as `fb87d39`: migration `0003_stage_node_contract` rebuilds `nodes` without cascading dependent rows, and the explicit backfill preserves columns, node ids, edges, runs, and policy history while mapping collisions deterministically. The focused migration suite passed 11 tests, including late-failure rollback, duplicate-stage rejection, conflicting policy-stage rejection, interstitial nodes, and idempotence. Full `pnpm check` passed 47 files / 1,425 tests with all workspace typechecks, lint, and formatting. `pnpm build` and `drizzle-kit check` passed. Source-only gitleaks found no leaks; `git diff --check` passed. Task 4 committed as `a0247ce`: stage nodes project columns, work nodes support nullable stage placement, canonical writes maintain the current columns mirror transactionally, and current DTO adapters reject pre-backfill rows. Focused repository tests passed 39/39; the engine suite passed 304/304; full `pnpm check` passed 47 files / 1,444 source tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, source-only gitleaks, and diff hygiene passed. Task 5 committed as `e708f44`: the node route creates canonical stages, rejects stage config on work nodes, supports interstitial placement, assigns new stages the next free order, and rejects conflicting placement fields. The legacy column PATCH route updates the stage and columns mirror atomically. Focused stage-node tests passed 7/7; the engine suite passed 311/311; full `pnpm check` passed 47 files / 1,451 source tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, source-only gitleaks, and diff hygiene passed. Task 6 committed as `f29f051`: the board graph response adds canonical `stage_nodes` and `work_nodes` beside legacy projections, board lanes follow stage order, null-stage work renders in the Between stages rail, and interstitial selection opens a read-only inspector that survives reload. Full `pnpm check` passed 49 files / 1,456 source tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, source-only gitleaks, and diff hygiene passed. Task 7 committed as `85a49f3`: stage settings update the canonical stage and columns mirror transactionally, bump policy version, and append policy history; explicit Add stage creates a canonical stage with the next order; unassigned work cards show stage-inherited executor provenance; mutation reloads own fresh generations and surface reload failures. Full `pnpm check` passed 50 files / 1,464 source tests with all workspace typechecks, lint, and formatting; engine passed 17 files / 312 tests and web passed 8 files / 69 tests. Build, Drizzle check, source-only gitleaks, and diff hygiene passed. The Playwright stage-settings flow is authored and listed but remains unrun pending browser authorization. Task 8 committed as `26b956f`: stage selection opens stage-owned controls and survives reload; placed work discloses inherited WIP, executor, reviewer, and retry policy, exposes policy inputs only after explicit override, and returns cleared overrides to inherited values on save; interstitial work stays read-only; work creation without retry policy inherits the placed stage retry while explicit retry remains authoritative. Full `pnpm check` passed 51 files / 1,471 source tests with all workspace typechecks, lint, and formatting. Build, Drizzle check, 20-file gitleaks, and diff hygiene passed. The Playwright node-workspace flow is authored and listed but remains unrun pending browser authorization.

The authorized Hermes ACP handshake spike is recorded in `docs/research/hermes-transport.md`; it sent no prompt and does not authorize an adapter replacement or live turn.

### Phase 5B - Board projection and node workspace

- [x] Render stage nodes as columns and interstitial nodes in a between-stages rail; committed as `f29f051`.
- [x] Add stage settings and explicit add-stage flow; committed as `85a49f3`.
- [x] Replace the node inspector with a role-aware node workspace; committed as `26b956f`.
- [x] Add insert-node-on-edge without creating a stage — bridging lives on the dependency row now that the canvas draws stages; `apps/web/test/insert-between.test.tsx` and `apps/web/e2e/insert-between.spec.ts` cover it.
- [x] Read the workspace the way an operator reaches for it — three defects fixed together, each with its case. The chevron beside the board title is where a person looks for settings, so its menu now carries Provider profiles and Board settings and the trigger is announced as "Board menu" (`board-switcher.test.tsx`: "offers the settings surfaces from the menu the chevron opens"); the inspector header is sticky inside the scrolling rail, so Close stays reachable (`inspector.css`, `.inspector-header`); and a node's type is named in words as a chip with an accessible "Type: Task" name (`node-workspace.test.tsx`: "names the node's type in words rather than showing its id"), with the insert dialog explaining the chosen type (`insert-between.test.tsx`: "says what the chosen node type is for"). The labels come from `apps/web/src/lib/node-type.ts`, which mirrors the `docs/domain-model.md` table.

### Phase 5C - Session-grade runs and attention

- [x] Implement durable, idempotent run commands; committed as `dffbd23`.
  - `run_commands` persists kind, payload, state, timestamps, and error code under unique `(run_id, idempotency_key)`.
  - Replay returns the same row before the run-state gate, so a late retry after the run finished still resolves. Claim/apply are compare-and-set; stale claims fail closed to `COMMAND_LEASE_EXPIRED`; an unclaimed command whose run ended becomes `abandoned`/`RUN_TERMINAL` on the next read.
  - Full source-only gate: 54 files / 1,541 tests; build, Drizzle check, 11-file gitleaks, and diff hygiene passed. Independent review approved; the second thermos round over the completed range was fixed and re-gated.
- [x] Add capability-gated interrupt, steer, and answer endpoints; committed as `c585ccb`.
  - `POST /api/runs/:id/commands` accepts a durable command; interrupt maps to the existing cancellation path with no durable row; steer and answer require `mid_run_input`.
  - `run.command.accepted` is emitted once per created command, `run.command.applied` once per applied command, and apply plus its event share one transaction. The executor gates on the running provider, settles an unknown delivery as `expired`, and the sweep never expires its own in-flight claims. `GET /api/runs/:id/commands` exposes command state.
  - Full source-only gate: 54 files / 1,596 tests; build, Drizzle check, 14-file gitleaks, and diff hygiene passed. Three thermos rounds returned FAIL; all blocking findings were fixed and re-gated, and the final two-item delta was parent-verified only.
- [x] Derive attention states from runs and interactions.
  - `apps/web/src/lib/attention.ts` derives needs-approval, needs-input, failed-retriable (including reclaimed runs), and completed-unseen from runs, interactions, selection, and local acknowledgements; no second status is persisted and no column was added.
  - Items carry structure, not sentences; the inbox composes its copy. Stale leases, superseded attempts, and completions older than 24 hours are hidden.
  - Full source-only gate: 56 files / 1,616 tests; build and diff hygiene passed. Review round one: correctness PASS, quality FAIL; a focused round two found three residual gaps, all fixed and re-gated. Shell-extraction, narrow-rail drawer, and render-tick items are recorded as deferred.
- [x] Implement the replay/live run console.
  - `apps/web/src/components/run-console.tsx` and `lib/run-events.ts` render replayed and live events once, pair tool calls, fold lifecycle events over the snapshot, show usage and retry history, and gate steer and interrupt on the run's capability and derived status.
  - A 201 acceptance is reported as a durable command awaiting the executor; only `run.command.applied` marks it applied. The web proxy now forwards the SSE query string, `Last-Event-ID`, and an event-stream accept, and holds the stream open.
  - Full source-only gate: 57 files / 1,624 tests; build and diff hygiene passed. Combined review returned FAIL with six findings, all fixed and re-gated.

### Phase 5D - Adapter contract and ACP follow-up

- [x] Research Hermes ACP 0.23.4 and zclaude at a pinned revision; record verified contracts and non-transferable choices.
- [x] Add the strict provider capability and source-liveness manifest and run snapshot.
  - `runtime/provider.ts` owns the strict seventeen-field manifest, a fail-closed parser, the steering-alias coherence check, and the cross-field pairings; the snapshot write boundary validates every adapter's capabilities before they become durable.
  - Hermes advertises its real surface and marks steering, dialogs, cost, and context window absent; the alias and `steering` cannot disagree.
  - Full source-only gate: 58 files / 1,637 tests; build and diff hygiene passed. Review returned PASS with five findings; the three mediums were closed and two lows recorded.
- [x] Run separately authorized ACP and Claude stream-json live-turn gates.
  - ACP (Task 15) verified 2026-11-30 against the connected `~/.hermes` with the gateway lock and state redirected to scratch: turn answered `READY` in 6.23 s with `end_turn` and a `usage` object on the reply, a Bash request produced `tool_call`/`tool_call_update` with no permission request, and `session/cancel` settled the turn as `cancelled` with no surviving process. Steering has no ACP method; a fresh isolated home still fails admission without a seeded credential.
  - Claude (Task 16) verified 2026-11-30 after the local endpoint recovered: exit 0 turn with `usage {input 4, cache_read 76651, output 601}` and cost `0.01676801`, 52 `content_block_delta` events under `--include-partial-messages`, an `init` capability array, exact-id resume, mid-run input that runs as a **queued follow-up turn** (turn 1 finished at 6.70 s, follow-up answered at 9.64 s), and an `interrupt` control request settling `aborted_streaming` at 4.78 s with no orphan.
  - Neither provider raised a permission prompt for a Bash call, so approval must come from configured policy, never from the mode name.
  - Remaining: a question/MCP elicitation on Claude, and the context-window value.
    Neither is reachable from a read-only probe: `claude --help` on 2.1.333 mentions
    only `--autocompact <auto|tokens>` ("auto, or at least 100k tokens"), which is a
    compaction threshold rather than the window, and no elicitation flag names a
    dialog. Both need a live turn that reports them, which costs a call and was not
    part of this pass.
- [x] Publish the adapter conformance matrix.
  - `docs/adapters/conformance.md` records three rows - Hermes stream-json, Hermes ACP, Claude stream-json - with transport, protocol version, per-capability evidence, unsupported actions, completion evidence, and fixtures.
  - `apps/engine/test/providers/capability-conformance.test.ts` fails when a manifest claims a capability without a seam (steering vs `sendCommand`, any dialog kind while the port has no dialog method) or names a transport the schema cannot express.
  - Closed: the manifest `transport` enum gained `bidirectional_stream_json` and Claude declares it, so no row is left naming a transport the schema cannot express.
  - Thermos review (2026-11-30): security FAIL / quality PASS. Fixed the probe workspace deletion, gateway leak and orphan evidence, the unvalidated snapshot pass-through, the duplicated coherence check, the overstated `source_liveness`, and the schema-restating assertions; probe loop duplication and the hardcoded `--max-turns 4` stay recorded debt. Re-gated at 59 files / 1,641 tests.

zclaude research is recorded in `docs/research/zclaude.md` at `5c7239f301c6960a0630f20487de536895c30ed1`. Claude Code `2.1.332` was driven live through `-p --output-format stream-json` on 2026-11-30: a real turn with usage and cost, partial deltas, the `init` capability array, exact-id resume, queued mid-run input, and an interrupt that settled `aborted_streaming`. A question/elicitation and the context-window value remain unmeasured, and the bidirectional transport needs a manifest value.

## Phase 6 - Human interaction loop

- [x] Implement questions and waiting states — ingestion seam `574439f`, answer delivery `50f5f87`.
- [x] Implement separate reviewer assignment and review run — `6ca6900`.
- [x] Implement approvals and rejection — same transaction as the review run, `6ca6900`.
- [x] Implement same-session resume where supported — the answer seam resumes when the provider advertises it, `50f5f87`.
- [x] Implement continuation handoff where required — `ff48c44`: a late answer continues the run and says so.
- [x] Implement attention inbox — `1f02df2`, derived in `apps/web/src/lib/attention.ts` with no second persisted status.
- [x] Verify worker cannot self-approve — `6ca6900` refuses a reviewer that resolves to the executor's identity and records the refusal.

## Phase 7 - Claude Code adapter

- [x] Verify installed Claude Code protocol — manifest derived from `claude 2.1.333`'s own help text, `e6ea34b`.
- [x] Implement stream-json process — `41f6a76`, review fixes at `06e6f93`.
- [x] Implement model discovery and selection — `e6ea34b` discovery, `3359092` factory selection.
- [x] Implement bidirectional input and session resume — resume and queued mid-run input verified live in Task 16; the manifest `transport` value is still open (see Phase 5D).
- [x] Implement permission and usage mapping — usage and cost normalized at `06e6f93`; approvals stay policy-driven because no provider raised a prompt.
- [x] Implement retry and continuation behavior — retry resolves through the same `resolveExecutor` door as every other run.
- [x] Run authorized bounded live smoke test — Task 16 verified 2026-11-30: exit-0 turn, usage and cost, 52 partial deltas, exact-id resume, queued follow-up, interrupt settling `aborted_streaming`.

## Phase 8 - Hardening

- [x] Add security regression tests — the workspace boundary is pinned (a `..` walk out, a symlink resolving out, an unsafe segment, 077-clear modes) in `security-workspace-containment.test.ts`; secret-shaped payloads are refused by `validateNoSecrets` at every durable schema with its own cases, including a credential-shaped model id at the profile boundary (`packages/contracts/test/provider.test.ts`: "rejects a credential value in a model id"). Covered by `runtime-supervisor-failures.test.ts`: a provider that echoes a credential in its own text leaves no value in the durable record, the run does not stay running, and it settles `provider_output_rejected` — a contract refusal, not a provider fault. An adapter argv that carries one is now refused before any child exists (`provider_argv_rejected`, pinned by "refuses an argv that would carry a credential, before any process starts", with the fake CLI's capture file asserted absent).
- [x] Add provider failure and recovery tests — `runtime-supervisor-failures.test.ts` pins a bare throw (unclassified failure, never auto-retried), an adapter message that does not survive, a double terminal command settling once, and a workspace that cannot be created. Two of them pin defects rather than desired behaviour, and say so: a stream that ends without a terminal record is settled `completed` with a synthesized summary, and a run's cause never reaches `onError`.
- [x] Verify redaction and path containment — path containment is covered by the cases above; redaction is enforced at the schema boundary and its cases live in `packages/contracts/test/security.test.ts`. The provider path has a case too: a provider that echoes a credential in its own text leaves no value in the durable record, the run does not stay running, and it settles with the code `provider_output_rejected` (`test/runtime-supervisor-failures.test.ts:494`), so the record distinguishes "rejected before storage" from "the model failed after storing". The adapter argv is the last surface before a child exists and now has its own guard: `provider_argv_rejected`, refused before the spawn.
- [x] Run UI and backend performance checks — `B-21` closed in `69fb4d1`: `pnpm perf` renders the real board at 50/100/200 stages and times a 200-stage snapshot read, with the numbers and the ceilings the harness asserts recorded in `docs/performance-budgets.md` (snapshot 22 ms of 400 ms; render 173/212/251 ms of 2,000 ms).
- [x] Run UX acceptance checks for visibility, review, failure, and retry flows — `docs/ux-acceptance.md` maps every criterion to the case that proves it, and `pnpm walk:ux` reports 23 pass with no `file-level` row. The three it once could not prove are closed: a stalled run states its silence (`run-liveness.test.ts`, `0472a44`), a review run shows its own progress labelled as the review (`0472a44`), and a board at 200 stages is asked whether it is still readable (`board-legibility.test.tsx`, `9dc6c73`). A dependency draws on the canvas and posts the inspector's payload (`06c2b67`).
- [x] Complete recovery runbook — `docs/runbook.md` covers a stuck lease, a `provider_error` with no detail, an engine that will not start, a migration refusal, wrong replay after restart, credentials in a payload, and the three operations that would make the graph lie.

## Phase 9 - Optional Tauri shell

- [x] Add native shell — Tauri v2 window in `apps/desktop`, `main.rs` navigates only
      once the web port accepts a connection.
- [x] Manage engine lifecycle from native shell — `engine_lifecycle.rs` supervises two
      children (engine on 4317, Next server on 4318), probes each on its own path, and
      shuts both down on window close.
- [x] Add OS notifications — `tauri-plugin-notification` is a dependency
      (`Cargo.toml:14`) and is used where a run settles (`engine_lifecycle.rs:27`, `:323`).
      Delivery is silent while the bundle is unsigned; that is B-13, not this line.
- [x] Verify packaging — `cargo tauri build --bundles app,dmg` succeeded on this machine (tauri-cli 2.13.0): `Work Graph.app` 3.72 MiB and `Work Graph_0.0.0_x64.dmg` 1.52 MiB in `target/release/bundle/`. `plutil -lint` on the bundle's `Info.plist` reports OK; `codesign -dv` reports "code object is not signed at all", so the artifact is unsigned and cannot be distributed; the bundled binary now starts with no credential at all; a token, when set, still gates every API path.

## Removed scope

- [-] Hermes board import/export.
- [-] Two-way Hermes Kanban synchronization.
- [-] Direct Hermes SQLite integration.

# Stage graph and executor switching: verified state

The board is two views of the same stages and the same runs: lanes group work by
stage, the canvas draws the stages themselves. Dependency edges belong to a node
and are read in its inspector; they are not the board's structure.

## Stage graph (the ruling)

`docs/plans/graph-stage-representation.md` states the model. The canvas renders
one node per stage in column order, carrying that stage's work counts, WIP limit
and executor; edges are the stage sequence. `lib/stage-graph.ts` is the pure
derivation and cannot emit a dependency edge — it takes no edges as input.
Column matching is by workflow state with position as tie-break and fallback;
an explicit column id on stage nodes is the recorded upgrade path.

Two thermos rounds followed and both returned FAIL on real defects, all fixed
in `2e3287a` and `683ac65`: a retry with an empty body could resolve another
profile on the same platform, the policy bound was enforced on the operator
path but not the supervisor's, tool classification granted every name it did
not recognise (MCP writes, spawn tools, unknown future tools), and the stage
card counted differently from its own lane. The card now calls
`summarizeColumn` — the lane's function — and reads its WIP limit, executor and
work join from the stage node instead of the mirrored columns table, so the
state-and-position match is gone.

A third round verified the fixes and found the remaining hole in the same
class: approvals were treated as a capability, so a read-only, no-network
profile still granted `Task`, whose child holds a shell. `ecf368e` makes a spawn
tool a write and a network reach, and gives the harmless tools (`TodoWrite`,
`ExitPlanMode`) their own class so default-deny stops withholding them from
restricted profiles. The same commit refuses half a retry target and refuses to
re-home a run whose own executor profile cannot be resolved.

Verified: repo-wide `pnpm check` 71 files / 1,804 tests with all workspace
typechecks, lint and formatting; live render at 1512×817 shows nine stage cards
in two rows, each reading its own counts and executor, joined by eight `next`
transitions with the row wrap dropping from bottom to top, fitted at 0.95.

## Dependencies on the node

The inspector tab is `Dependencies`, grouped `Blocks` / `Blocked by`, each row
read from the node's end of the edge with the raw type kept visible, plus a
header count so a dependency is visible without opening the tab. Creation and
deletion are the same `board.createEdge` / `board.deleteEdge` calls the tab
already made.

## Replacement runs

`POST /api/runs/:id/retry` replaces a settled run on another platform, profile,
or model: same node, same lineage, fresh session. Settledness is the status
class, not two status names, and `assertReplaceable` refuses in order — not
settled, node already live, run already replaced. A replacement resolves the
target profile's worker model server-side and refuses a model the profile does
not offer, so a platform switch cannot carry the previous provider's model
string. A request naming only a platform resolves that platform's profile. The
node's retry policy is enforced, not only recorded. The next brief carries the
prior run's conclusion from its `run.completed` summary.

## Tool grants

Tool class is read from the base name, so `Bash(git status:*)`,
`Read(/repo/**)` and `WebFetch(domain:x)` meet the same scope, network and
approval rules as bare names; a bare denial covers every parameterised form; an
unmapped filesystem scope withholds instead of falling through to granted.

## Gates

Full `pnpm check` passed 74 files / 1,826 tests with all workspace typechecks,
lint and formatting, after `rm -rf apps/engine/dist apps/web/.next
apps/web/tsconfig.tsbuildinfo`. `pnpm test:e2e` passed 9 tests twice in a row,
each run reporting "1 seeded board(s) and no survivors" from the wiped root, with
Playwright starting both services on 4417/4418 itself and seeding before boot. Two 5-second web-test timeouts seen
under a loaded `pnpm check` passed in 1.12s alone and in the clean rerun; the
quoted numbers are the clean rerun's. `git diff --check` clean;
gitleaks reported no leaks on every commit's staged set; `apps/web/next-env.d.ts`
was a dev-server artifact and was not committed.

## Recorded deferrals

- A run's usage is the sum of its `usage.recorded` events. Both adapters report
  per-attempt numbers, so a three-turn run's cost is three records added together.
  A provider that reported a cumulative figure instead would be double counted;
  the ceiling is recorded in `recordedUsage`, and the upgrade is a `cumulative`
  flag on the record rather than a guess about which adapter is in the room.
- Reading a canvas in a browser test must use a foreground tab: a background tab
  defers ResizeObserver, which leaves react-flow nodes unmeasured and blank.

## Review round: 6c37417..HEAD

Thermos, two reviewers on the same diff, both completed. Four findings were real and
are fixed here:

- **Usage was summed from overlapping records.** Anthropic's stream reports one
  turn's tokens from `message_start`, `message_delta`, an `assistant` message and a
  terminal `result`; summing them made a completed Claude run's usage roughly three
  times its real spend. Usage records now name their `turn` in both the provider
  output and the event, and a settlement takes each turn's largest figure per key
  before adding turns together.
- **The usage read was capped at the run's first 100 events.** `listRunEvents`
  defaults to a page ordered oldest-first, and usage arrives at the end of a
  stream, so a long run recorded a prefix of its spend as the whole of it — or
  `null`. `RunRepository.listUsageEvents` is a targeted query over
  `usage.recorded` rows with no page boundary, and a supervisor case pads 150
  events before the record to prove it.
- **The usage read ran before the settleability guard**, so every refused
  settlement paid for a scan whose result was discarded. It now runs after the
  guard and before the transaction opens.
- **The retry-refusal append could escape the catch that exists to prevent an
  escape.** A failing `getNode` or `appendEvent` would have marked a settled run's
  settlement as failed; it is now guarded and reported as `schedule_retry_event`.

Two were the reviewer's own error, checked against the source before changing
anything:

- "The web fallback lost parity with the retry control because the engine now
  requires a worker model." `providerProfileSchema` declares `models` as `.min(1)`,
  and `resolveProfileModel` falls back to `models[0].id`, so the engine's filter
  cannot exclude a schema-valid profile. The web comment's claim holds; the filter
  guards a future schema rather than a live rule.
- "The transport assertion is tautological." Fixed rather than dismissed: the case
  now asserts the pairing that matters — Claude's channel is bidirectional while
  `steering` and `mid_run_input` stay false — so a name that implies a capability
  fails there.

Also fixed: the e2e seed refuses to wipe a path that is not a `.e2e*` directory
(it deletes at import, before anything could check the variable), the `run.progress`
message bound is exported from the contract instead of copied, and the parser
builds its session output in one place. Two cases pin the resume behaviour the
late-assigned id created: a resumed run whose id arrives at the end continues, and
one that returns a different id is refused as a fork.

Recorded, not fixed: `keepsSession` is defined by comparing the retry strategy
against one of its values, so a fifth strategy silently changes session retention;
`writeTerminal`'s scan is synchronous work on a request path for a queued
cancellation; a run settled before this change keeps `usage: null` with no
backfill; and `globalSetup` fails the suite on a single transient fetch.

## Thermos round: 789d741..HEAD

Two reviewers on the wave's diff. One real defect, fixed in `f7657d9`: a shutdown
that ran between `spawn()` and the child being stored found nothing to take and
returned, after which the child was stored and never signalled — an engine holding
the port for the life of the machine, past where the watchdog could see it. Storing
the child now re-reads the shutdown flag and kills what it just stored. Also fixed
there: the health probe accepted any `200` on the port, so a foreign process bound
first read as ready — it now requires the engine's own body — and a test crashed on
an unset `TMPDIR`.

Confirmed sound, with the evidence: the truncation probe never writes its sentinel
row (sliced before enqueue; 101 is the query ceiling, `>cap` covered by
`http-sse.test.ts:165`); `cleanup`/`close`/`onClose` re-entrancy is safe because
`cleaned` is set before the re-entrant call; token handling is clean on every path
(env-only, never argv, redacted `Debug`, no token in any error variant); CSP and
capabilities are minimal; no credential or machine path in a tracked file.

Recorded, not fixed:

- `SSE_REPLAY_LIMIT` must stay at or below the queue capacity — both are 100, and
  nothing ties them. Raise the limit above capacity and replay delivers zero frames
  and the stream ends, because overflow clears buffered frames.
- The double-settle case is a defence pin, not a regression test: it passes if
  either guard survives, and reaches a private through a cast that erases the
  command type.
- The supervisor harness is now the fourth copy in the suite — 37% of the new file,
  already diverged (`ManualClock` lost `advance`).
- A peer that stops reading but never closes still holds its connection;
  `socket.end()` never flushes a zero window. This is the one `it.skip`, and
  `it.fails` is the marker that would go red when it is fixed.
- `apps/desktop` sits outside every gate: no `package.json`, no cargo workspace, no
  CI. A one-line `package.json` with `cargo fmt --check && cargo clippy && cargo test`
  would put it inside `pnpm check`.
- A run whose stream ends with no terminal record still settles `completed`.
- Phase 8's redaction half is unproven at the provider path: contract-level
  `validateNoSecrets` is well covered, but nothing shows what happens when a
  provider's own output carries a credential-shaped string through to an event.
- Phase 8's performance budgets are not started: no board-size or publish-load
  budget exists on either side.

## Board editing: built and verified in the bundle

A stage is a node and nothing else (`2f84f87`): the `columns` table, `createColumn`,
`mapColumn` and the backfill module are deleted, migration `0005` drops `column_id`, and
board creation takes `template: "default"` (six ordered stages) or `template: "scratch"`
(one Done stage whose policy is the definition of done).

The screen does all nine behaviours the contract names (`d8e7eef`): create a board from a
template or from scratch with the definition-of-done stage previewed first, add and delete
stages and tasks, switch boards from the name's chevron, and an empty board that names its
next action. Tests: `apps/web/test/board-editing.test.tsx` and `board-switcher.test.tsx`.

Two thermos passes on the engine commit found real defects and all are fixed in `4b487fb`:
migration `0005` lost every work node's stage reference on an upgrade, deleting an
API-created stage returned 500 because `node.created` names it and the FK cascaded into the
append-only event log, and archiving a finished task blocked everything downstream forever.
The events-to-nodes foreign key is gone — an audit row outlives the row it describes — and
readiness treats an archived completed node as satisfied.

Verified in the packaged app, with no checkout on the path: a scratch board is created with
its Done stage; a stage added through the API deletes with 204; a task placed in Done
archives on delete and stays on the board; the default template reports stages at orders
0-5 for triage, ready, running, review, done, archived. `stage-engine.sh` now refreshes the
bundled engine and its migrations, because the first rebuild of this feature shipped stale
migrations and looked like an application bug (`422ed25`).

Gate: `pnpm check` 1,876 passed, 1 skipped at `422ed25`.

## The first run that finished

Verified in the packaged app with no checkout on the path, on a fresh database:

- `POST /api/provider-profiles` → 201, `models: ["deepseek-v4.1-flash:1017"]`,
  `role_defaults.worker` the same, `tool_permissions` carried back in the list.
- `POST /api/boards {template:"scratch", default_executor_profile_id}` → 201.
- `GET /api/nodes/:id/executor-resolution` → `{ok:true, platform:"hermes", level:"board"}`.
- `POST /api/nodes/:id/runs` → 201 queued; the run reached `completed` in **14 seconds** with
  `usage.input_tokens 14070`, `output_tokens 31`, `cache_read_tokens 7424`, a
  `provider_session_id`, and a provider transcript whose one text event is `hello` — the
  reply the task asked for. The task sits in `done`.

Three defects stood between the previous attempt and this one, each invisible until something
ran: the bundle never enabled an adapter (`no adapter is registered for this platform`), a
Finder-launched app inherits launchd's PATH so `hermes` was not on it (`known_directory`
resolution now answers, proven under `env -i PATH=/usr/bin:/bin`), and an empty allow list was
read as "grant nothing", which failed every profile the form can create.

## Settings a person can actually use

Verified in the packaged app (fresh database, engine under the bundle):

- `GET /api/platforms` → hermes with **100** models from three sources
  (`configured` 1, `endpoint` 20+, `catalog` the rest) and 8 effort levels; claude with 2
  documented aliases and 5 levels. Read from the CLIs' own files and `--help`; no credential.
- A profile created with `effort: "ultra"` (201) ran a task that reached `completed`
  (`usage.input_tokens` 14,089), so the level reaches argv in the shipped build.
- An effort the platform does not advertise is refused at the boundary (400), not stored.
- A board created with `default_reviewer_profile_id` keeps it, and the same profile as the
  executor is accepted — a one-profile machine has to be able to say who reviews.

The screen: one Settings dialog with Executors (global, reusable by every board) and This board;
the reviewer list no longer hides the chosen executor; the profile form fills models and effort
from detection while keeping typed input; the seeded stage guide expands instead of cutting off
at two lines.

## Ports the shell chooses, not ports it assumes

The bundle pinned 4317 (engine) and 4318 (web). Anything already on those ports — a dev
engine, an e2e run, another copy — looked exactly like the bundled pair: the shell's engine
failed to bind, the window navigated anyway, and the UI showed a stranger's boards. It cost
two verification rounds before it was recognised.

Both children now get a port the OS confirms is free, taken before either starts, and the
engine's CORS origin follows the web port. Verified in the bundle: web on an ephemeral port,
`GET /api/platforms` answering through its proxy, a task run reaching `completed`
(14,076 input tokens) while an unrelated server still held 4318.

## The data root left the bundle

The engine resolved its data root beside itself, inside `Contents/Resources`: a Developer ID
signature would make that read-only and an update replaces it wholesale, so an install would
take every board with it. The shell now passes application support
(`~/Library/Application Support/dev.workgraph.desktop/engine`) and creates it first.

Proven on a fresh root: the engine holds that database open, and a task run reached
`completed` (12,536 input tokens, 7,332 cache reads). The bundle path holds no database.

## What the double review changed

Two reviewers read the whole B-04 diff. Everything below is a defect they found that the
tests did not, and each is now refused at the boundary with a test that fails when the gate
is removed:

- the board reviewer was checked for existence only, so a profile with no reviewer model — or
  on a platform without an adapter — was accepted and every review then failed;
- an effort level was accepted for any platform, although Claude stops at `max`;
- clearing a profile's worker model left any board defaulting to it refusing every run;
- a profile named only as a reviewer counted as unused, so deleting it silently cleared the
  board's reviewer through the foreign key;
- the board tab's copy still said the reviewer was copied to every stage;
- detection resolved two binaries through a synchronous login shell on the engine's event loop
  on every call; the answer is now reused for five seconds.

The shell took two more: both ports are now held at once so they cannot collide, the window is
only navigated once the web child answers with its own document title, and ⌘Q shuts down both
children instead of orphaning the web one.

Four structural findings were recorded as B-31 (settings dialog split), B-32 (profile routes out
of `server.ts`), B-33 (one effort table), B-34 (no board contract) rather than fixed here.

## The second review found the gate bypassed three ways

The board-level reviewer gate was real; the promise around it was not. Closed since:

- one `assertUsableDefault(profileId, role, field)` now stands where five near-copies did, and
  stage and node defaults get the same role check (the board keeps the extra promise that this
  engine can run the platform);
- a profile cannot drop its reviewer model while a board, stage or node names it as reviewer;
- a provider that asks a question and ends its turn settles `provider_turn_ended` rather than
  `missing_terminal_record`, so the question expires and the answer starts a continuation run;
- the no-op `assertReviewerSeparation` is gone.

Recorded, not fixed: B-35 (the SSE route owns transport policy) and B-36 (terminal settlement
has no single home).

## Backlog

`docs/backlog.md` carries the gap between the product as designed and as built: eighteen
items, each with what a user sees, what the code shows, and the decision it waits on. It
supersedes ad-hoc notes about "what is still missing" — new gaps go there, and the item
ids (B-01 …) are what commits and plans refer to.

## Next action

The stage-graph ruling is applied: the canvas draws stages, dependency edges
live on the node. Phase 7 (Claude Code adapter) is closed through Task 7. The
e2e suite now owns its services and its data: `pnpm test:e2e` starts an engine on
`.e2e-data` and a dev server against it and passes 8 tests from empty, replacing
the spec that asserted the old dependency canvas.

The double review of that wave produced eleven findings and every one is now
fixed. The two structural ones were mechanism problems, not instances: a tool
class had to be added to four membership tests, and executor coherence was
checked at three doors with three strengths while the only method that creates a
run checked nothing. One `reach()` table and one `resolveExecutor` at that
boundary replaced both. On the web side the derivation was returning working
memory (five fields nobody read) while the panel kept three of its own copies of
the executor fallback; it now returns `inherited`, `effective`, `overridden`,
`retryOffer` and `executorChangeNote`, and the panel reads them.

The e2e suite was the least honest part of the repo and is now the strictest:
the data root is wiped at boot and `globalSetup` fails the run if a board
survived, the ports are the suite's own, and the canvas assertions count what
React Flow drew rather than what the panel computed beside it.

The replacement-run control is covered end to end: `scripts/seed-e2e-run.ts`
writes the settled run the engine cannot create over HTTP, and
`e2e/replacement-run.spec.ts` clicks the offer and asserts the queued attempt and
its once-only rule.

The retry refusal is closed: `run.progress` carries an optional bounded `message`,
and the supervisor appends "Automatic retry not queued: <reason>" to the failed run
instead of leaving a `retriable` run with no successor and no explanation.

Three items from the approved list are done. `globals.css` is now five sheets —
`globals.css` (tokens, base, shell), `board.css`, `inspector.css`,
`attention.css`, and the existing `graph-view.css` — split by grouping rules that
share a selector so no selector crosses a file, and proved by a computed-style
snapshot of 199 board elements and 280 inspector elements at 1440/1000/720px with
zero differences after rescoping the one rule the snapshot caught. The stage
sequence is serpentine, so the second row runs right to left and the wrap is a
vertical drop. Decision B is decided as far as the CLI allows: the run's Hermes
profile now decides the brief's allow list, deny list, and withheld reasons, and
`--toolsets` stays operator-configured because Hermes selects groups, not tools.

The Phase 4 live smoke was run against Hermes v0.23.5 and now **passes**. The
first attempt failed, and the failure was the gate doing its job: the adapter's
argv included `--run-budget`, which v0.23.5 rejects in the gateway path (`use
agent.run_budget_seconds in config.yaml`), and the child's `system/init` record
carries `session_id: ""` — the session is assigned when the run ends, not when it
starts — so the parser classified every run as `invalid_provider_stream`. Two
fixes: the flag is gone (the engine's own timer already enforces the budget and is
the only place that can kill the process group), and the parser reads an empty
init id as "not yet assigned" and adopts the terminal id, emitting the session
event from there.

Verified live: board `b_live`, node `n_live`, one Hermes run through the engine —
`queued → running → completed`, exit `Completed.`, session
`local-c76c9c42…22626c`, and attempt 2 because attempt 1's failure auto-retried.
The raw stream is kept under the smoke's raw root: init with an empty id, one
`text` delta `ready`, and a `result` carrying `tokens {input 26739, output 111}`.

**Found by the same gate, and now fixed:** the run recorded `usage: null` while
its stream reported tokens. A settlement now reads the run's own `usage.recorded`
events — they were already durable — and writes the last one onto the run, so a
completed run carries `{input_tokens, output_tokens, total_tokens,
cache_read_tokens, cache_write_tokens}` exactly as the provider reported it, and a
settlement that reports no usage leaves the column alone rather than clearing it.
Verified live after the change: run 1 on the reseeded board completed with
`{input_tokens 26437, output_tokens 106, total_tokens 26543, cache_read_tokens
26368, cache_write_tokens 0}`.

## Executor effort and platform detection

A provider profile now carries `effort`: a nullable level shared by every platform
(`packages/contracts/src/provider.ts`). It is stored on `provider_profiles`, accepted by create and
patch, returned by the profile projection, and applied by both adapters — Hermes as
`--reasoning <level>`, Claude as `--effort <level>`. The one level table
(`apps/engine/src/providers/effort-levels.ts`) also feeds the probe, and a level a platform does
not advertise refuses the run with `invalid_provider_configuration` naming `{platform, effort,
flag}` instead of being dropped.

`GET /api/platforms` answers "what can this machine run" from `hermes profile list` (the
discovery parser, not a second one) and `~/.hermes/config.yaml`, then
`endpoint_model_metadata.json`, then `model_catalog.json`, in that source order, de-duplicated and
capped at 100 ids per platform. Claude reports its documented aliases, narrowed to the ones its
`--help` names. Every spawn is bounded at 5 s, no credential is read, and an adapter that is
disabled has no entry at all.

Verified: `apps/engine` `pnpm exec tsc --noEmit` exit 0; `pnpm exec vitest run` 38 files,
632 passed / 1 skipped; root `pnpm -r typecheck` exit 0.

## One node shape

The engine kept a legacy `Node` projection beside the work node: a placed-work shape whose only
pointer to a stage was a synthesised `column_id`, rebuilt on every read and stripped before every
parse. It is deleted. `getNode`, `listPlacedNodes`, `createWorkNode` and `updateWorkNode` are the
whole verb set, `GraphNode` is `WorkNode`, and `column_id` left the contract — the field had
described a table that migration 0005 dropped. `nodeSchema`, `mapNode`, `createNode`,
`updateNode`, `getWorkNode` and `listNodes` are gone with it, and `stage: z.null()` left the work
node because nothing read it.

Board gained a contract (`packages/contracts/src/board.ts`) and the per-platform effort table
moved into contracts, so the engine, `GET /api/platforms` and the settings form read one list
(`PROVIDER_EFFORT_LEVELS`). The SSE transport owns the write and the drain deadline
(`writeFrame`), the route owns the replay page, and the queue capacity is that page's function.

Verified: root `pnpm check` exit 0, 1,982 passed across 91 files. Packaged bundle rebuilt and run
(ports 61417/61416): `column_id` absent from graph and create responses, a node created by
`stage_node_id`, and a live task run settling `completed` at 12,533 input tokens, `ready → done`
by stage. `snapshot.nodes` (placed, what readiness runs on) and `snapshot.work_nodes` (includes
interstitial work) remain separate by design, documented in `docs/backlog.md` under B-37.
