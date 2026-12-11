# Phase 6 - Human interaction loop

Phase 5 closed the execution surface: durable commands (`interrupt`, `steer`, `answer`), a derived attention inbox, and a replay/live run console. What is missing is the loop those commands were built for. Today an interaction can be read and an answer can be accepted, but no provider can ask, no reviewer run is created, and a provider without exact resume has no continuation path.

This plan closes that loop without inventing capability a provider does not have. No current adapter advertises `question_prompts`, `permission_prompts`, `plan_dialogs`, or `elicitation`: Hermes Tier 2 and ACP advertise them as absent, and Claude's live gate observed no dialog. So the ingestion seam is built and proven against a deterministic provider, and the surfaces stay visibly disabled wherever a manifest says the capability is absent. A live dialog proof lands only when an adapter advertises one and its own gate runs.

## What already exists

| Piece                                                         | Location                                        | State                      |
| ------------------------------------------------------------- | ----------------------------------------------- | -------------------------- |
| Interaction contract, request/response text gated for secrets | `packages/contracts/src/interaction.ts`         | Complete                   |
| `answer` command with `interaction_id` binding                | `packages/contracts/src/run-command.ts`         | Complete                   |
| Interaction events and `interaction` scope                    | `packages/contracts/src/event.ts`               | Complete                   |
| Waiting interactions projected into attention                 | `apps/web/src/lib/attention.ts`                 | Complete (read side)       |
| `waiting_input` / `waiting_approval` / `review` statuses      | `packages/contracts/src/run.ts`                 | Complete (never entered)   |
| Reviewer separation helper                                    | `packages/contracts/src/reviewer.ts`            | Complete (unused by a run) |
| Reviewer profile on node and stage                            | `apps/engine/src/graph/repository.ts`           | Complete                   |
| Provider dialog seam                                          | `apps/engine/src/runtime/provider-execution.ts` | Complete (Task 1)          |
| Interaction writer                                            | `apps/engine/src/runtime/supervisor.ts`         | Complete (Task 1)          |
| Reviewer run creation                                         | —                                               | **Missing**                |
| Continuation run                                              | —                                               | **Missing**                |

## Tasks

### Task 1 - Interaction ingestion seam

Status: implemented 2026-11-30 at `574439f`.

Add a provider-neutral `InteractionSink` to the run executor: a typed callback the adapter calls with a `question` or `approval` request, carrying the provider's own correlation id. The engine persists the interaction as `waiting` and appends `interaction.requested` in the same transaction, then moves the run to `waiting_input` or `waiting_approval`. Ingestion is idempotent on `(run_id, provider_request_id)`: a replayed provider record cannot create a second interaction.

A provider whose manifest does not advertise the dialog kind cannot reach the sink; the executor refuses the request and records `PROVIDER_DIALOG_UNSUPPORTED` rather than silently dropping it.

Verification: a deterministic fake provider emits a question and an approval; both rows persist, both events append once under a replayed record, and the run enters the matching waiting status. A manifest without the capability produces the refusal code and no row.

Implementation notes: the seam is a normalized provider output (`interaction`) plus `assertInteractionCapability`, and the supervisor owns persistence. Ingestion is keyed on the adapter's request id stored in the request context, because the interactions table has no correlation column yet; a replay therefore compares one string instead of relying on insert conflict handling. Settling a waiting run exposed a real gap: `failActive`, `writeTerminal`, and the queue's compare-and-set all refused to terminate anything but `starting` or `running`, so a provider that asked and then died left the run stuck holding its lease. All three now share one settleable-status set.

Verified: `pnpm check` at the code commit, 59 files / 1,643 tests. Two supervisor scenarios pass: the same question yielded twice then a provider failure leaves exactly one `waiting` interaction and one `interaction.requested` event; a manifest without `question_prompts` leaves no interaction and fails the run with `provider_dialog_unsupported`. Only `question` is exercised end to end; `approval` shares the same path but has no scenario of its own until Task 3 creates approval interactions.

Files: `apps/engine/src/runtime/provider.ts`, `apps/engine/src/runtime/provider-execution.ts`, `apps/engine/src/runs/repository.ts`, `apps/engine/src/db/schema.ts` (only if the correlation column is absent), tests.

### Task 2 - Answer delivery and first-writer-wins resolution

Status: implemented 2026-11-30 at `50f5f87`.

Bind the `answer` command to its interaction at claim time: the command's `interaction_id`, `run_id`, and `node_id` must match a `waiting` interaction on a live run. The first answer wins; a second answer while the first is in flight is rejected as `COMMAND_INTERACTION_MISMATCH`. An answer that arrives after the run has moved is recorded as `interaction.stale` with the run state that superseded it, never as a successful answer.

Delivery uses the adapter's command seam where it exists. Where the provider cannot take mid-run input, the answer is not lost: it becomes the seed of a continuation run (Task 4).

Verification: answer applied once; duplicate rejected; answer to a cancelled run yields `stale` and no `interaction.answered` event; a steer-capable fake resolves through `sendCommand`; a non-steering fake produces a continuation seed.

Implementation notes: resolution commits with the apply, after the provider accepted the command. Resolving before delivery was the first attempt and the review rejected it: `answered` is terminal, so an answer the provider never received would leave a decided interaction and a run that can no longer be asked. The apply now reports a discriminated outcome - applied, mismatch, invalid, absent - so a race, a malformed answer, and an engine fault are three different records instead of one catch-all rejection, and a thrown fault settles as an unknown outcome rather than as a verdict on the human's answer. `apps/engine/src/runs/interaction-answer.ts` owns the mapping and re-parses through `interactionSchema`, so an invalid resolution cannot reach the repository: a question needs non-empty text, an approval needs an explicit boolean verdict and records `approver_kind: "human"`. A malformed response rejects the command as `COMMAND_ANSWER_INVALID` instead of failing the run. An applied answer returns the run from `waiting_*` to `running` in the same transaction as the command.

Admission is a second, read-only check that runs before the provider is handed the command, using the same predicate the apply transaction runs, so a refused answer has no provider-side effect and the apply needs no rollback path. A refusal carries its own failure code, so the delivery loop never translates an outcome into policy, and a response the contract cannot read is refused as `COMMAND_ANSWER_INVALID` rather than expiring as an engine fault.

Remaining debt, recorded rather than hidden: `resolveAnswerInteraction` still re-types the response field set that `packages/contracts/src/interaction.ts` owns (`answeredResponseSchema` is private there), so the shape has two declarations and the whole-interaction re-parse keeps them honest. Moving the construction into the interaction contract is the fix. And the `stale` interaction status described above is still unreached: settlement expires (not stales) a dialog, and `stale` exists only for approvals. Task 3 owns reviewer-run approvers and the stale-approval path.

Verified: `pnpm check` after both review fixes, 60 files / 1,652 tests. Four resolver cases (question, blank answer, approval without a verdict, approval verdict slot) and four supervisor scenarios: an answer resolves and resumes the run; a second answer is rejected as a mismatch before delivery, with one `interaction.answered` event and one provider command; a malformed answer is rejected as `COMMAND_ANSWER_INVALID` with the interaction still `waiting` and zero provider commands; and a delivery that throws leaves the interaction `waiting`, the run in `waiting_input`, and the command `expired`.

Files: `apps/engine/src/http/run-commands.ts`, `apps/engine/src/runtime/run-command-delivery.ts`, `apps/engine/src/runs/repository.ts`, tests.

### Task 3 - Reviewer runs and approvals

Status: implemented 2026-11-30 at `6ca6900`. A completed worker run settles with its review run created in the same transaction; a reviewer that resolves to the executor's identity is refused and recorded.

Create a review run from the node's `reviewer_profile_id` (falling back to the stage default) after the executor run settles. Separation is enforced with `addReviewerSeparationIssue`: an executor cannot be its own reviewer, and a run whose reviewer equals its executor is never created. An approval interaction's resolution names `approver_kind` plus `responded_by`; `reviewer_run` must name a different run and `reviewer_node` a different node, so self-approval is unrepresentable rather than merely rejected.

Verification: a settled run creates one review run with a distinct profile; the same-profile case is refused with the separation code; an approval answered by the executor's own run id is rejected by schema; an approval by a reviewer run is recorded with its run id.

Implementation notes: the reviewer resolver already existed in `packages/workflow/src/resolution.ts` (`resolveReviewer`, including `reviewer_not_separate`, `review_node_self`, and edge-derived selection), so the new `apps/engine/src/runs/review.ts` adds only the decision layer: `planReviewRun` returns a review input, `none` when the node has no reviewer configured, or `refused` with `REVIEWER_NOT_SEPARATE` / `REVIEWER_UNRESOLVED`. It refuses on the executor's profile **or** the same platform and model, because a distinct profile running the identical model is not independent review. Only a completed worker run earns a review; a review never reviews a review. An approval's approver is now read from the response and validated by the interaction contract, so a reviewer run naming its own run, or a reviewer approval naming no run, fails the re-parse and is refused as `COMMAND_ANSWER_INVALID`.

Verified so far: `pnpm check` at `add4570`, 61 files / 1,661 tests. Six planner cases (distinct profile plans; same profile refused; distinct profile with the same model refused; no reviewer configured plans nothing; unfinished and reviewer runs plan nothing; missing reviewer profile refused) and three approval-identity cases (reviewer run recorded with its id; own-run approver refused; reviewer approval without a run refused).

Settlement wiring: the supervisor already holds the graph repository, so `planReview` reads the board snapshot at settlement time rather than receiving an injected planner. The review run is created inside the settlement transaction with its own `run.queued` event, and a refusal appends `run.review_refused` with `{ code, issues }` - a new vocabulary entry with its own payload contract, so the refusal is visible instead of silent. Two guards keep it from looping or duplicating: only a completed `worker` run earns a review, and `findReviewRun` skips a run that already has one.

Verified: `pnpm check` at `6ca6900`, 61 files / 1,663 tests. Two supervisor scenarios: a completing worker run creates a reviewer run with the distinct profile, the reviewed run id, and its own `run.queued` event; a distinct profile that resolves to the executor's model is refused and records `REVIEWER_NOT_SEPARATE`.

Thermos on the settlement wiring returned FAIL from both passes and the shared top finding was real: planning ran inside the terminal transaction, so a malformed node, profile, or edge anywhere on the board could roll back a finished run. Fixed at `2ff753e` - planning and creation now run after the completion is durable, in their own transaction, and a failure is reported rather than unwinding the run. The same pass found that an approval could assert its own approver; a claim naming a reviewer run is now accepted only when that run exists, reviewed this run, and finished, and the same for a reviewer node.

Deferred findings, recorded with their reason rather than dropped:

- _One review per run is a read, not a constraint._ `findReviewRun` plus a create inside one transaction holds today, but `validateLineage` permits a second run with the same `reviewed_run_id`. The fix is a partial unique index on `runs(reviewed_run_id)`; it needs a migration, so it is queued rather than smuggled into this task.
- _The review run duplicates the queued-run construction._ `runs/commands.ts` owns the "everything null" queued input and the queued-event payload; the supervisor now writes both again. Exporting one `queuedRunInput` and one `queuedEvent` from that module is the fix.
- _Review-edge projection is duplicated._ `packages/workflow` already computes `ReviewEdge[]` from a snapshot for transition validation; the supervisor recomputes it. Export the helper instead.
- _A same-node reviewer cannot record itself as approver._ When no `reviews` edge exists, the review run is created on the reviewed node, but the interaction contract requires `approver_node_id !== node_id` for a `reviewer_run` approver. Either the planner materialises a distinct review node or the contract relaxes the binding to run identity. Not resolvable inside this task without a product decision.
- _Planning lives in the supervisor._ `planReviewEvents` reads the graph, resolves identities, and builds a run inside a 1,400-line class the plan already names for extraction.

Two notes for whoever reads this next. The test harness seeded provider profiles with a string model list and an empty `tool_permissions`, which the graph repository rejects on parse; the fixtures are now contract-shaped, because anything that resolves a reviewer has to read profiles. And a review run that the live supervisor picks up immediately may already have completed by the time a test inspects it, so the assertion checks identity rather than the transient status.

Files: `apps/engine/src/http/server.ts`, `apps/engine/src/runtime/supervisor.ts`, `apps/engine/src/runs/review.ts`, tests.

### Task 4 - Continuation runs where resume is unsupported

Status: implemented 2026-11-30 at `ff48c44`. A late answer continues the run instead of being refused, and says so.

The decision this needed was made: a command may target an ended run when it is an answer, because the alternative - a refused answer plus a follow-up the human must open by hand - is the outcome the product is trying to avoid. The continuation is the run that carries the work forward, and the human is told the answer arrived late rather than left to infer it.

Three contract facts shaped the implementation, each read rather than assumed:

- `claim` requires a live parent run, so a late answer could never be claimed by it. `claimLateAnswer` is the inverse guard - it requires a terminal parent - so the two paths can never take each other's commands.
- `abandonAccepted` settles unclaimed commands when a run ends, which would have destroyed the late answer before anyone saw it. It now excludes answers; the supervisor settles those.
- `attempt greater than 1 requires retry_of_run_id` made a continuation unrepresentable, because a continuation is not a retry. The rule now accepts either link: an attempt is any new start of the same work.

Notification is part of the payload, not an afterthought: `run.continued` carries the answer, who gave it, the interaction it answers, the run it continues, and `late_answer: true`. A reader that ignores the flag gets the fact wrong, so the field is a literal `true` rather than a boolean to be inferred.

Thermos returned FAIL from both passes, and the overlap was three real defects, all fixed at `e66df1a`:

- A refusal never became terminal. `reject` matches a claimed row, so rejecting the `accepted` row the scan had just read wrote nothing: the command stayed pending forever, `listForRun` showed it as pending, and because the scan is ordered sixteen such rows would starve every later late answer. Claim first, then decide.
- The apply was atomic on one caller and not the other. The same function ran inside the caller's transaction on the live path and bare on the late path, so a throw after `apply` left a command marked applied with no run and no events. Claim, apply, run creation, and both events now share one transaction, and events publish only after it commits.
- One expired dialog could seed several continuations. The bound counted ancestors, so each sibling saw an empty chain and the same answer submitted twice put two workers on one node. A run continues at most once (`CONTINUATION_ALREADY_STARTED`), and depth still bounds the chain.
- The wake was wired to a second `DurableRunCommandService` that the HTTP route never touched, so a late answer waited for an unrelated event. The composition root builds one instance and gives it to both.

Recorded rather than silently accepted: an answer's text is not validated against the dialog's options, because the live path validates shape rather than choice and a continuation has no live dialog to resolve; and the wake's production wiring is proven by reading the composition root, not by a test that drives the HTTP route into a settlement. `responded_by` is bounded but still caller-supplied, so the audit record names the submitter rather than an authenticated actor - there is no authenticated actor yet.

Gate: `pnpm check` 64 files / 1,691 tests at `e66df1a`; earlier phase numbers as noted below. Untested at the supervisor level: the chain-bound refusal (`COMMAND_CONTINUATION_LIMIT`) is covered by the planner's six cases but no engine scenario drives a chain to its bound and accepts the refusal; and the wake on submit is exercised through the durable service rather than the HTTP route.

Verification: a non-resuming fake produces a continuation run with `continuation_of` set and an identical snapshot; a resuming fake resumes in place with no new run; a third continuation in a chain is refused past the recorded bound.

Implementation notes: `apps/engine/src/runs/continuation.ts` owns the decision, and `CONTINUATION_LIMIT = 2` is stated once. Resume requires both a live session and `exact_resume: true` on the manifest - a session alone is not a promise the adapter can continue it. A continuation copies the immutable snapshot (node, platform, model, executor profile, policy version, adapter identity) and starts with no session of its own. The bound limits new sessions only: an adapter that can resume keeps resuming however long the chain is, because refusing it would lose work for no reason. The chain is walked from `continuation_of` links, never inferred from timestamps or attempts.

Six cases at `00b4de0`: resume with a session and `exact_resume`; continue with no session; continue with a session but no exact resume; the snapshot copies the adapter identity; a chain at the bound is refused; and a resumable adapter still resumes past the bound.

Files: `apps/engine/src/runs/repository.ts`, `apps/engine/src/runtime/provider-execution.ts`, `apps/engine/src/db/schema.ts`, tests.

### Task 5 - Waiting surfaces

Status: implemented 2026-11-30 at `1f02df2`.

Surface a waiting interaction in the node workspace with its request, its options, and an answer form that goes through the command endpoint. Controls a manifest does not support are disabled with the reason from the manifest, not hidden silently. Attention items for interactions already exist; they gain the answer affordance and stay acknowledge-only where the run cannot accept an answer.

Verification: workspace renders a waiting question with options and submits an answer through the command route; a non-supporting manifest renders the control disabled with its reason; the attention row for the same interaction contains no second status.

Implementation notes: `apps/web/src/lib/dialogs.ts` owns the pure decisions (which dialog is answerable, whether a manifest supports it, what the response body is, the idempotency key), and `apps/web/src/components/interaction-panel.tsx` renders them. The panel answers an expired dialog too, because the engine continues the run from it; it states that as a warning before submission rather than after. Disabled controls carry the provider's own reason (`question_prompts`, `permission_prompts`) so a gap reads as a fact about the provider, not a missing feature. Attention stays derived: the row selects the node, the panel owns answering, and no second status was added.

The existing `node-workspace` test mock carried no `runs` or `interactions`, which the panel needs; the mock now states empty arrays, so a snapshot without runs is a test fixture that says so rather than a crash.

Files: `apps/web/src/components/node-workspace.tsx`, `apps/web/src/components/attention-inbox.tsx`, `apps/web/src/lib/types.ts`, tests.

### Task 6 - Documentation

Status: implemented 2026-11-30 at `docs/adapters` update.

Record the ingestion, resolution, reviewer, and continuation contracts in the adapter docs and the conformance matrix, including that no shipped adapter advertises a dialog and what a live dialog gate would need to prove.

Files: `docs/adapters/conformance.md`, `docs/adapters/hermes.md`, `docs/adapters/claude.md`.

## Validation

Per task: focused suite plus `pnpm typecheck`. Phase gate: full source-only `pnpm check` after a clean build, gitleaks over changed files, and `git diff --check`. Every number quoted is an observed run against a named revision.

No live provider run is implied by this plan. The dialog seam is proven against a deterministic fake provider until an adapter advertises the capability and its own live gate runs.

## Risks

| Risk                                                | Mitigation                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------------- |
| A dialog seam nobody can exercise becomes dead code | It is exercised by a fake provider every run and gated by the manifest |
| Answering into a dead run looks successful          | Stale resolution is a recorded status, not a silent no-op              |
| Reviewer separation drifts into a convention        | The same helper validates schema and run creation                      |
| Continuation runs become invisible retries          | Each carries `continuation_of` and appears in the retry history        |
| A second status appears for interactions            | Attention stays derived from the interaction row only                  |
