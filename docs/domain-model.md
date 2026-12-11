# Work Graph - Domain Model

## Canonical statement

The work graph is the source of truth. A node is a durable unit of intent. An edge is a typed relationship between nodes. A run is an execution attempt attached to a node. A column is a workflow state applied to nodes. An interaction is a human-originated decision attached to a run.

## Node kinds

There is one kind of work node: a task. Work is not classified into milestones,
decisions, reviews, or artifacts, because the classification only ever changed
the label on the card while the engine treated every work node the same.

| Kind  | Purpose                                      |
| ----- | -------------------------------------------- |
| work  | Concrete bounded work; executable when placed |
| stage | A workflow column: state, policy, and guide  |

A node's kind never changes. What a stage means for the work in it is carried by
the stage's own policy, not by the node.

## Edge types

| Edge       | Direction            | Semantics                                                                   | Blocking                   |
| ---------- | -------------------- | --------------------------------------------------------------------------- | -------------------------- |
| blocks     | source -> target | Target cannot become ready until source reaches a satisfying terminal state | Yes          |
| decomposes | parent -> child  | Parent outcome depends on child outcomes                                    | Configurable |
| informs    | source -> target | Context flows to target but does not gate it                                | No           |
| follows    | source -> target | Preferred ordering without a hard gate                                      | No           |
| relates    | source -> target | User-defined nonblocking relation                                           | No           |

Review is a stage policy, not an edge: `review_required` on the node, the
stage's reviewer default, and the board's reviewer decide who reviews. An
artifact is attached to the node that produced it, so no edge has to carry it.

Every edge has:

- id
- board_id
- source_node_id
- target_node_id
- type
- required
- label
- metadata
- created_at

Cycles are rejected for blocking edge types. Nonblocking cycles are allowed only when explicitly marked informational.

## Terminal and satisfying states

A work node is satisfying in `done`, and a stage may override that with
policy.satisfying_states. An empty list uses the default.

A blocking edge is satisfied only when the source node reaches a satisfying state and required evidence exists.

Reopening a satisfying node invalidates dependent downstream nodes according to the invalidation rules below.

## Node fields

    id
    board_id
    title
    body
    workflow_state
    kind
    stage_node_id
    order
    executor_platform
    executor_profile_id
    model_override
    reviewer_profile_id
    review_required
    retry_policy
    workspace_id
    priority
    acceptance_criteria[]
    result
    metadata
    created_at
    updated_at
    completed_at

Optional fields:

- parent_node_id for display grouping, not as a substitute for typed edges
- external_ref for a provider-specific identifier
- policy_version
- last_run_id
- deleted_at, set when a card is deleted for good: the row stays for the runs that
  reference it and every read filters it out
- metadata.advance_pending, written when a finished run's lane names a next lane the
  engine may not enter because it asks a person

Executor resolution order:

1. Explicit node platform, profile, and model override.
2. Column default executor profile.
3. Board default executor profile.

Reviewer resolution order:

1. Explicit node reviewer profile.
2. Stage default reviewer profile.
3. Board default reviewer profile.

The orchestrator is never the implicit reviewer.

## Run states

    queued
    starting
    running
    paused
    waiting_input
    waiting_approval
    review
    completing
    completed
    failed
    cancelled
    reclaimed

A run belongs to exactly one node. A node may have many historical runs but at most one active run.

A waiting run remains the same logical run. Human input does not create a new run unless the provider cannot resume the original session.

## Run execution fields

Every run snapshots:

- platform
- model
- executor_profile_id
- policy_version
- role
- attempt
- retryability
- retry_reason
- retry_actions
- retry_of_run_id
- continuation_of_run_id
- provider_session_id
- reviewed_run_id
- origin_state: the lane a follow-up was started from, so the card can return there
  when the run settles
- workspace_id
- lease_owner
- lease_expires_at
- heartbeat_at
- started_at
- ended_at

Platform and model are immutable for a run. Changing either creates a new run.

## Retry classification

- retriable: same configuration can be attempted again safely.
- retriable_with_changes: retry requires a different model, platform, workspace, or human decision.
- non_retriable: retry would repeat a known invalid or unsafe action.
- unknown: the engine cannot classify the failure yet.
- not_applicable: the run has not failed and has no retry decision.

Every unsuccessful run exposes its classification and available retry actions. Automatic retry is bounded and audited.

## Interaction states

    waiting
    answered
    approved
    rejected
    expired
    cancelled
    stale

A stale approval retains its original response and approver, and records stale_at plus stale_reason.

Interaction types:

- question
- approval
- steer

An interaction is bound to node_id, run_id, and interaction_id. A response is valid only for that binding.

## Readiness algorithm

A node is eligible to become ready when all conditions hold:

1. Its current workflow policy allows entry to ready.
2. Every required incoming blocks edge is satisfied.
3. No active run exists for the node.
4. No unresolved required interaction exists.
5. Its platform, model, and executor profile resolve to an available configuration or it is intentionally unassigned.
6. Its reviewer resolves to a profile separate from the executor when review is required.
7. Its workspace is available or can be created under policy.

Readiness is recomputed from durable graph state. It is never inferred only from a UI drag.

## Transition rules

A transition changes node.workflow_state and may:

- open or close a run
- create an interaction
- require evidence
- notify the local user
- invalidate downstream nodes
- assign a reviewer
- change executor profile

A transition never silently creates or deletes graph edges. Those are separate audited operations.

## Reopen and invalidation

When a satisfying node is reopened:

1. The reopen is recorded as an event.
2. Every required downstream dependent is evaluated.
3. Nodes that consumed the reopened result are invalidated to the policy-defined rework state.
4. Active dependent runs are paused or cancelled according to provider capability.
5. Review approvals tied to the old result are marked stale.
6. The graph emits a new readiness snapshot.

Invalidation must name the ancestor and the reason. Silent downstream completion is forbidden.

## Workspaces

Workspace kinds:

- scratch: fresh managed directory for one node.
- dir: persistent user-selected directory.
- worktree: Git worktree derived from a repository and branch.

A run receives exactly one workspace. Provider subprocesses must receive that workspace as their working directory and must not gain broader filesystem access unless explicitly granted.

## Artifacts

Artifacts have:

- id
- node_id
- run_id
- name
- media_type
- storage_path
- metadata
- created_at

Artifact paths are canonicalized and confined to the board's artifact root. Provider output cannot choose an arbitrary storage path.

## Comments

A comment is a request written against a node after it was scoped, and the record of
which run read it. Comments have:

- id
- node_id
- author: human or agent
- body
- created_at
- read_by_run_id (null until a run's brief carries it)
- read_at

Comments are append-only by database trigger, and carry no foreign key to `nodes`:
the row is evidence of what was asked, and it outlives the card it describes the way
events do. A run reads the comments no run has read yet; the read is recorded the
moment the brief exists, so a retry cannot claim the same request twice and a later
run is not told what the previous one already carried.

## Questions

A file's preview is a document, not raw bytes: Markdown is rendered as structure, JSON is
reprinted with indentation, and anything else is shown as it is. What a reader copies is
exactly what is shown, and a quote becomes the text of a request — the card's next run is
told it, and the thread records it like any other request.

A comment's `kind` is derived when the row is read: `engine` entries are notices, an entry
against a run by a model is that run's answer, and anything else is a person's request. A
notice exists so the thread can say a run ended without answering instead of stopping at the
request.

A review run is planned in the lane the reviewed run happened in, and carries that lane as
its `origin_state`: a review is work, so the card enters Running while the reviewer executes
and returns to the lane when it settles.

A question is open exactly while it is `queued` or `running`; settling it is the one
transition, and the update matches only those two states, so a second write changes
nothing and announces nothing. An engine that stops mid-answer leaves rows open, which the
partial unique index would turn into a permanent refusal — boot therefore settles them as
`failed` with `QUESTION_ABANDONED` and announces each on the stream. Cancelling settles the
row whether or not an answer is still in flight.

A question is asked beside a card, not of it. It is stored in `node_questions`
(id, node_id, body, attachments_json, escalated_run_id, status, answer, error,
platform, model, usage, created_at, answered_at) and answered once, from a snapshot of
the card and its latest run.
There is no path from this table into a brief, so a question cannot change what
the card is or what its next run is told; no run row, lease, event, or transition
is created by asking one. One question per card may be open at a time.

An attachment is an image the person pasted or dropped into the ask: up to four,
6 MB each, png/jpeg/webp/gif. The bytes live in
`questions/<question_id>/attachments/<name>` and `attachments_json` keeps only what
they were — name, media type, size — so the row stays small and an answer can be read
against the picture a day later. An answerer that can be handed an image gets it in
the same message as the text; one that cannot is shown the names and told not to
describe a picture it never saw.

`escalated_run_id` points at the run the person handed the question to when the
snapshot could not answer it. The escalation writes the question into the card's
requests and starts that run in one call, so there is no state where the request
exists and the run does not; the question keeps its own answer.

## A run's answer in the thread

`node_comments` carries both a person's request and a run's conclusion. `run_id` names
the run whose answer an agent entry is (null for every request), and it is unique, so a
settlement that runs twice writes one entry. `CommentRepository.pending` reads
`author = 'human'` only: an answer is evidence for a reader, never an instruction to the
next run.

## Artifact versions

`artifacts` keeps one row per (node, name) — the copy a reader opens. `artifact_versions`
keeps one row per (run, name), written as each run settles. A version is a *copy*: every
run of a card writes into the same workspace, so a row that pointed at the run's file
would serve the newest bytes under an older run's number. Registration copies the file to
`<versionsRoot>/<node>/run-<id>/<name>` and commits the artifact row with it, so
`GET /api/artifact-versions/:id/content` always serves what that run actually left.
Version numbers count within a name, oldest first.

## Events

Events are append-only and durable. Every meaningful mutation records:

- actor type: human, orchestrator, worker, engine
- actor id
- node_id and run_id when relevant
- event type
- structured payload
- timestamp

Events are the audit trail and the source for SSE replay.

## Invariants

I1. One canonical graph per board.

I2. A node has at most one active run.

I3. A run cannot mutate a node it does not own.

I4. A worker cannot alter workflow policy or graph topology unless explicitly delegated.

I5. A blocking cycle is invalid.

I6. A node cannot complete while a required incoming block edge is unsatisfied.

I7. A waiting interaction blocks completion of its run.

I8. Reopening a satisfying node invalidates dependent work.

I9. All AI transitions are proposals until validated.

I10. No team or organization identity exists in the model.

I11. Platform and model are immutable within a run.

I12. A required reviewer is separate from the orchestrator and the implementing worker.

I13. Retry preserves history and cannot create a second active run for the node.

I14. Every unsuccessful run exposes a retry classification and available next actions.
