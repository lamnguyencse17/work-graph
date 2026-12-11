# Work Graph - Workflow Contract

## Purpose

Custom columns define how work progresses. Each column combines a human-readable guide with machine-enforced policy. The workflow compiler turns both into a deterministic brief for the agent and a validator for its proposed transitions.

## Column definition

    id
    board_id
    name
    description
    guide_markdown
    order
    color_token
    icon
    workflow_state
    policy:
        allowed_from[]
        allowed_to[]
        entry_criteria[]
        exit_criteria[]
        required_artifacts[]
        required_checks[]
        satisfying_states[]
        approval_policy
        approval_condition
        executor_override
        wip_limit
        runtime_controlled
    default_executor_profile_id
    default_reviewer_profile_id
    retry_policy
    policy_version

## Guide versus policy

The guide is natural-language instruction for humans and agents.

The policy is authoritative structured behavior.

If they conflict, the structured policy wins for execution and the conflict is surfaced to the human.

## Default columns

- Triage
- Todo
- Ready
- Running
- Waiting on Input
- Blocked
- Review
- Done
- Archived

The default board is a starting template. Every column is editable.

## Transition proposal

An agent submits:

    {
      "node_id": "n_...",
      "run_id": 42,
      "proposed_state": "review",
      "summary": "Implementation complete; tests pass.",
      "evidence": [
        {"type": "test", "name": "unit", "status": "passed"},
        {"type": "artifact", "id": "a_..."}
      ],
      "completed_checks": ["unit", "typecheck"],
      "unresolved_risks": [],
      "approval_request": null
    }

The proposal is data. It is never executed directly.

## Validation pipeline

A proposed transition passes through these gates in order:

1. Schema validation.
2. Run ownership validation.
3. Current-state validation.
4. Allowed-transition validation.
5. Executor, model, and reviewer resolution.
6. Graph readiness validation.
7. Entry and exit criteria validation.
8. Required artifact validation.
9. Required check validation.
10. Approval-policy validation.
11. Transactional state update and event append.

A failure returns a structured reason and leaves durable state unchanged.

Validation evaluates source-column exit requirements and target-column entry requirements. Required artifacts, required checks, and approval policies are the ordered union of both columns; a direct transition cannot bypass a target requirement. Reviewer separation compares against the fully resolved executor identity, including board defaults.

## Deterministic versus judgment gates

Deterministic gates belong in code:

- allowed states
- required parents
- required artifacts
- required checks
- run ownership
- approval requirements
- WIP limits
- cycles
- workspace availability

Model judgment may propose:

- whether requirements are clear
- whether evidence is sufficient
- whether a risk is acceptable
- whether work belongs in a different column

The engine records the proposal and the validation result separately.

## Approval policies

Supported policies:

- none
- human_required
- reviewer_required
- conditional

A worker cannot satisfy its own approval requirement. The approving actor must be a different run, a separate reviewer node, or the human. The orchestrator is not the implicit reviewer.

A lane may name the state a finished card advances to (`advance_on_complete`), and
the engine moves the card there — unless that lane's approval policy is anything but
`none`. Entering a lane that asks a person is the person's act, and the engine never
supplies it. When the engine declines, it writes `advance_pending` on the node — the
run, the lane the card is in, the lane waiting, and the reason — and the card shows
which lane is waiting until the card moves or a newer run becomes the latest. A card
whose run finished is never silently stuck.

Conditional approval uses a structured `approval_condition` containing a fact, operator, and value. The condition is evaluated by the engine; guide text is never evaluated as policy.

## Executor and reviewer resolution

Executor resolution has two stages:

1. Resolve the profile: explicit node executor profile, then column default executor profile, then board default executor profile.
2. Resolve platform and model: explicit node platform/model override, then column executor_override, then the resolved profile's role defaults.

A column executor_override never selects a profile by itself. The resolved profile must support the selected platform.

Reviewer resolution:

1. Explicit node reviewer profile.
2. Stage default reviewer profile.
3. Board default reviewer profile.

The selected platform and model are recorded on the run and shown in the UI. A change creates a new run.

## Retry policy

Each column and node may define:

- maximum automatic attempts
- allowed retry platforms and models
- whether checkpoint resume is preferred
- whether a human decision is required before retry
- conditions that make a failure non-retriable

Every unsuccessful run exposes retry options. Unsupported options are disabled with a reason. Automatic retry never loops silently.

## Workflow brief

Before a run starts, compile:

- board goal
- node title and body
- requests written since the card was scoped and not yet read by a run
- acceptance criteria
- platform and model
- reviewer profile when review is required
- current column guide
- current column policy
- allowed transitions
- required evidence and checks
- graph neighbors and states
- input artifacts
- prior decisions
- prior run summary and retry classification
- workspace scope
- available tools
- prohibited actions
- approval boundaries

The brief is versioned. A run records the policy version it executed under.

A follow-up started on a card that sits in another lane is work on that card, so the
card moves into the running lane while the run executes and returns to the lane it was
started from when the run settles — completed, failed, or cancelled. The lane it came
from is recorded on the run (`origin_state`), not guessed from the transition history,
and the brief is compiled before the move so the run is briefed on the lane it was
queued in. The lane's own policy decides each move: a card whose lane does not name the
running lane keeps its place.

A request is appended to a card rather than written into its body, so the body keeps
the scope the earlier runs were given. The run whose brief carried a request is
recorded beside it, and no later run repeats it: a thread that re-sent every request
on every attempt would bury the one that is new.

## Prompt contract

The system prompt should instruct the agent:

1. Execute only the assigned node.
2. Read the compiled workflow brief before acting.
3. Stream meaningful progress.
4. Ask through the interaction mechanism when a required decision is missing.
5. Do not invent graph edges, policy, credentials, or approvals.
6. Produce artifacts inside the assigned workspace.
7. End with a structured transition proposal.
8. Stop if run ownership or graph state no longer matches the brief.

## Example: Review column

Guide:

“Inspect the implementation diff, verify acceptance criteria, run required checks, and return Done or Changes Requested with evidence. Do not modify implementation code.”

Policy:

- Entry requires a completed implementation run.
- Reviewer resolves to a separate reviewer profile or review node.
- Required artifacts: diff summary and test result.
- Allowed exits: Done, Changes Requested, Blocked.
- Done requires reviewer evidence.
- Changes Requested returns the node to the recorded implementer state.
- The reviewer run cannot approve its own implementation run or an orchestrator run.

## Policy versioning

- A column edit creates a new policy version.
- Active runs retain the version they started with.
- New runs use the current version.
- A policy migration never silently changes the meaning of historical events.

## Failure behavior

Invalid or ambiguous transitions fail closed:

- no status change
- no downstream promotion
- structured error event
- human-visible reason
- retry allowed only after the underlying condition changes
