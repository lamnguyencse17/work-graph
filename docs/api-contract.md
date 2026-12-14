# Work Graph - API Contract

## Status

Status: every route below is implemented in `apps/engine/src/http` and exercised by the cases `docs/ux-acceptance.md` cites. Shapes and authorization rules are normative.

## General rules

- JSON request and response bodies.
- Zod validation at the engine boundary.
- Local session token required for all routes except /health.
- Origin validation required for mutating routes when Origin is present.
- No team or user identity fields.
- Errors use a stable shape:

  {
  "error": {
  "code": "TRANSITION_REJECTED",
  "message": "Required check typecheck has not passed.",
  "details": {}
  }
  }

## Health

GET /health

Response:

    {
      "status": "ok",
      "engine": "ready",
      "version": "dev"
    }

## Boards

GET /api/boards

Response:

    {
      "boards": [
        {
          "id": "b_...",
          "name": "Default",
          "goal": "",
          "latest_event_id": 42
        }
      ]
    }

POST /api/boards

Request:

    {
      "name": "Default",
      "goal": "Build a local AI work system."
    }

Response: board object.

GET /api/boards/:id/graph

Response:

    {
      "board": {},
      "stage_nodes": [],
      "work_nodes": [],
      "edges": [],
      "runs": [],
      "interactions": [],
      "latest_event_id": 42,
      "readiness": [],
      "readiness_summary": { "total": 0, "ready": 0, "blocked": 0 }
    }

`stage_nodes` and `work_nodes` are the only names for the two kinds of node. The
`columns` and `nodes` aliases that repeated them are gone: a lane is a stage
node, and a card is a work node.

## Nodes

POST /api/nodes

Request:

    {
      "board_id": "b_...",
      "type": "task",
      "title": "Implement graph readiness",
      "body": "...",
      "workflow_state": "todo",
      "executor_platform": "hermes",
      "executor_profile_id": "hermes-default",
      "model_override": "hermes-default-model",
      "reviewer_profile_id": "reviewer-default",
      "review_required": true,
      "acceptance_criteria": [
        "Blocking cycles are rejected.",
        "Ready nodes have all required parents satisfied."
      ]
    }

PATCH /api/nodes/:id

Allowed fields: title, body, priority, acceptance_criteria, executor_platform, executor_profile_id, model_override, reviewer_profile_id, review_required, retry_policy, metadata. Workflow state changes use the transition route. Executor changes apply to future runs and never mutate an active run.

## Stages

PATCH /api/stages/:id

Allowed fields: `title`, `description`, `guide_markdown`, `order`, `color_token`,
`icon`, `workflow_state`, `policy`, `default_executor_profile_id`,
`default_reviewer_profile_id`, `retry_policy`. A patch that changes anything
stamps a new `policy_version` and records it.

A stage is patched by `title`, the same field `POST /api/nodes` creates one with.
The `name` spelling — and the redundant `type: "stage"` a create used to accept —
belonged to the retired column projection and are refused rather than ignored.

## Edges

POST /api/edges

Request:

    {
      "board_id": "b_...",
      "source_node_id": "n_...",
      "target_node_id": "n_...",
      "type": "blocks",
      "required": true
    }

Response: edge object or structured cycle/validation error.

DELETE /api/edges/:id

Response:

    {
      "deleted": true,
      "readiness_changed": ["n_..."]
    }

## Transitions

POST /api/nodes/:id/transitions

Request:

    {
      "run_id": 42,
      "proposed_state": "review",
      "summary": "Implementation complete.",
      "evidence": [
        {"type": "check", "name": "typecheck", "status": "passed"}
      ],
      "completed_checks": ["typecheck"],
      "unresolved_risks": [],
      "approval_request": null
    }

Response:

    {
      "accepted": true,
      "node": {},
      "event_id": 77
    }

Rejection:

    {
      "accepted": false,
      "reason": "REQUIRED_CHECK_MISSING",
      "details": {"check": "unit"}
    }

## Node lifecycle

DELETE /api/nodes/:id

A card that has runs is archived rather than removed, and the event says so
(`node.updated` with `archived: true`, `reason: "delete_requested"`). A lane that
holds no work node is deleted; one that still holds work answers
`409 STAGE_NOT_EMPTY` with the count.

POST /api/nodes/:id/purge

Removes a card from every view as a tombstone — the row stays for the runs that
reference it, and `deleted_at` is set. Writes `node.deleted` with
`{run_count, reason}`.

Response:

    {
      "purged": true,
      "node_id": "n_...",
      "run_count": 3,
      "event_id": 11918
    }

`404 NODE_NOT_FOUND` for a card the board does not know; `409
STAGE_NODE_NOT_PURGEABLE` for a lane, which is removed from the board's settings
instead.

GET /api/nodes/:id/executor-resolution

The verdict the Run button reads, so the screen never re-derives it:

    {
      "resolution": {
        "ok": true,
        "platform": "hermes",
        "profile_id": "pp_...",
        "model": "deepseek-v4.1-flash",
        "issues": []
      }
    }

`409 EXECUTOR_UNAVAILABLE` carries the same `issues[]` when nothing resolves:
each is `{level, code, reason}`.

POST /api/nodes/:id/children

Request: `{"run_id": 42, "title": "...", "body": "...", "acceptance_criteria": [], "priority": 0}` — the run that picked the
parent up asks for the split, and the grant is read from `allow_decompose` on the
card or its stage. A run whose card carries no grant is refused
(`409 DECOMPOSE_NOT_GRANTED`), a child is never itself decomposable, and a card
with the maximum number of children refuses another. A child is created in the
parent's stage with `blocks` and `decomposes` edges, and the response is `201`
with the child node.

## Questions

A question is asked beside a card and answered from a snapshot of that card — no
repository, no network, no run. Nothing a question does is read by a run, and a
question cannot change the card.

GET /api/nodes/:id/questions

Response:

    {
      "questions": [
        {
          "id": "q_...",
          "node_id": "n_...",
          "body": "Does the away rule need a server check?",
          "status": "answered",
          "answer": "...",
          "model": "deepseek-v4.1-flash",
          "attachments": [
            {"name": "bug.png", "media_type": "image/png", "size_bytes": 20481}
          ],
          "escalated_run_id": null,
          "created_at": "..."
        }
      ]
    }

POST /api/nodes/:id/questions

Request:

    {
      "body": "What is wrong in this screenshot?",
      "attachments": [
        {"name": "bug.png", "media_type": "image/png", "data_base64": "..."}
      ]
    }

At most four attachments, each at most 6 MB decoded, media type one of
`image/png`, `image/jpeg`, `image/webp`, `image/gif`; a name is a file name and may
not carry a path separator. The route's own body limit is set to fit four images,
so the screenshots a person actually pastes are not refused (every other route
keeps the 1 MiB JSON limit). The engine writes each file to
`questions/<question_id>/attachments/<name>` and keeps what it was on the row, so
an answer can be read against the picture later.

Response: `202` with the stored row. `409 NODE_ARCHIVED` on an archived card,
`409 QUESTION_OPEN` while another question on the card is still being answered,
`409 QUESTIONS_UNAVAILABLE` when the resolved executor cannot answer questions.

POST /api/nodes/:id/questions/:question_id/escalate

Writes the question into the card's requests and starts a run on the card in one
call, so there is no state where the request exists and the run does not. The
question keeps its own answer and points at the run through `escalated_run_id`.

Response:

    {
      "run": {"id": 53, "status": "queued"},
      "question": {"id": "q_...", "escalated_run_id": 53}
    }

`409 QUESTION_OPEN` for a question still being answered; `409
QUESTIONS_UNAVAILABLE` when the card's executor cannot answer questions.

POST /api/questions/:id/cancel

Settles a queued or running question as `cancelled`; its answer is never
written.

## Comments

GET /api/nodes/:id/comments

POST /api/nodes/:id/comments

A comment is a request the next run reads, or an answer a run wrote back. Bodies
pass secret validation before they are stored. A run's own answer is not a
request: `GET /api/nodes/:id/comments` returns both, and the brief compiler reads
only the unread requests.

## Skills

GET /api/skills

The engine crawls the skill folders of the adapters this install has
(`~/.hermes/skills` and `~/.claude/skills`) and answers the names and descriptions
it found, so the lane form offers a real selection rather than a text box. The
crawl is read-only, bounded, never follows a symlink, and does not leave the skill
tree; it is cached for five seconds.

Response:

    {
      "skills": [
        {
          "name": "humanizer",
          "description": "Rewrite AI-sounding text so it reads naturally.",
          "source": "hermes"
        }
      ]
    }

## Browser

POST /api/browser/open

Opens a page in the browser the agent itself drives — the CDP endpoint
(`WORK_GRAPH_BROWSER_CDP_URL`, `http://127.0.0.1:9222` by default) — so a step a
person takes there (a sign-in, a code, a consent, a payment) is in the profile the
next run reads. The engine never fetches the page: it asks the browser for a new
tab, and the URL travels as a query parameter.

Request:

    { "url": "https://app.example.com/signin?next=%2Freports" }

Response:

    { "opened": true, "url": "https://app.example.com/signin?next=%2Freports" }

Refusals: `400 VALIDATION_ERROR` for anything that is not an http(s) address or
that carries a username and password; `409 BROWSER_UNAVAILABLE` when the engine
has no endpoint configured or the browser does not answer, and the body names the
endpoint that was tried.

## Provider profiles

GET /api/provider-profiles

Response:

    {
      "profiles": [
        {
          "id": "hermes-default",
          "platform": "hermes",
          "name": "Hermes default",
          "models": ["model-a", "model-b"],
          "capabilities": {
            "liveStreaming": true,
            "midRunInput": false,
            "sessionResume": true
          }
        }
      ]
    }

## Runs

POST /api/nodes/:id/runs

Request: empty object. Platform, model, executor profile, role, and retry policy are resolved from the node and its column at queue time; callers cannot override an immutable run snapshot.

Response:

    {
      "run": {
        "id": 42,
        "status": "queued",
        "platform": "hermes",
        "model": "model-a"
      },
      "event_id": 77
    }

A node with an existing non-terminal run returns `ACTIVE_RUN_EXISTS`. An unresolved executor returns `EXECUTOR_UNAVAILABLE`. After a terminal failure, the next manual run increments the failed attempt and links `retry_of_run_id`; after a terminal success, it starts a fresh attempt chain at `1`.

A failed manual rerun preserves `provider_session_id` only when the prior run failed with a recorded session and platform, model, and executor profile are unchanged. A changed executor starts a fresh provider session. Session ids are bounded, format-validated, and credential-checked. Once a provider activates, the run may also carry `provider_version`, `provider_profile`, `provider_name`, and `provider_capabilities`; these fields appear in run responses without exposing credentials. Session and snapshot persistence is compare-and-set: the first identity is pinned, and a profile/provider mismatch clears the inherited identity so the next manual rerun starts fresh.

GET /api/runs/:id

Response:

    {
      "run": {},
      "events": [],
      "interactions": [],
      "artifacts": []
    }

POST /api/runs/:id/input

Request:

    {
      "message": "Use per-account limits, not per-IP."
    }

Response:

    {
      "accepted": true,
      "interaction_id": 9,
      "capability": "mid_run_input"
    }

If unsupported:

    {
      "accepted": true,
      "interaction_id": 9,
      "capability": "queued_for_resume"
    }

POST /api/runs/:id/interrupt

Request:

    {
      "reason": "User requested stop."
    }

Response:

    {
      "accepted": true,
      "run": {}
    }

POST /api/runs/:id/cancel

Request: empty object.

Response:

    {
      "cancelled": true
    }

Returns `RUNTIME_UNAVAILABLE` when no supervisor owns the engine, or `RUN_NOT_CANCELLABLE` when the run is terminal or not owned by this engine.

POST /api/runs/:id/retry

Request:

    {
      "strategy": "same_configuration",
      "executor_profile_id": "hermes-default",
      "model_override": "model-a",
      "reason": "Transient provider failure."
    }

Strategy values:

- same_configuration
- different_model
- different_platform
- checkpoint_resume
- continuation

Response:

    {
      "accepted": true,
      "retryability": "retriable",
      "run": {
        "id": 43,
        "status": "queued",
        "attempt": 2,
        "retry_of_run_id": 42
      }
    }

Unsupported retry:

    {
      "accepted": false,
      "retryability": "non_retriable",
      "reason": "The failed action requires a human decision before retry."
    }

## Interactions

POST /api/interactions/:id/response

Request:

    {
      "response": "Per account.",
      "decision": "answer"
    }

Decision values: answer, approve, reject.

Response:

    {
      "accepted": true,
      "interaction": {},
      "run_status": "running"
    }

## Events

GET /api/events?board_id=b_...&after=42

Response: `text/event-stream`. `Last-Event-ID` is accepted when `after` is absent. Replay returns at most 100 events in ascending id order; a full batch closes the stream so the client reconnects from the last received id. Live events are broadcast from the bounded broker without database polling. Each subscriber queue holds at most 100 events; a slow consumer is disconnected.

Each event follows `docs/event-contract.md`.

## Artifacts and downloads

GET /api/nodes/:id/artifacts

Every artifact filed against a card, with the run that wrote each one.

GET /api/nodes/:id/output

The card's newest run, its artifacts, and the stage it is in — the inspector's first
read.

GET /api/artifacts/:id/content and GET /api/artifact-versions/:id/content

The file, with a safe content type. Artifact paths are resolved server-side and
confined to the board artifact root.

GET /api/artifacts/:id/download and GET /api/artifact-versions/:id/download

The whole file as an attachment, named for the run that wrote it, so the work can be
taken off the card. `content-disposition: attachment; filename="<run's name>"`.

GET /api/runs/:id/artifacts/download

One archive per run: `run-<id>-artifacts.zip`, entries `run-<id>/<name>`. The
archive is stored, not deflated, so its bytes are reproducible and the engine needs
no compression dependency. `404 NOT_FOUND` for a run the board does not know;
`410 ARTIFACT_UNAVAILABLE` when no file the run wrote still exists.

## Authorization matrix

| Route                           | Human | Orchestrator run | Worker run |
| ------------------------------- | ----- | ---------------- | ---------- |
| Read graph                      | Yes   | Scoped           | Scoped     |
| Create node                     | Yes   | Delegated        | Delegated  |
| Create edge                     | Yes   | Delegated        | No         |
| Start run                       | Yes   | Delegated        | No         |
| Configure executor and reviewer | Yes   | Delegated        | No         |
| Retry run                       | Yes   | Delegated        | No         |
| Send run input                  | Yes   | No by default    | No         |
| Answer interaction              | Yes   | When assigned    | No         |
| Propose transition              | Yes   | Yes              | Yes        |
| Change policy                   | Yes   | No               | No         |

## Rate and size limits

Initial limits:

- JSON body: 1 MiB, except `POST /api/nodes/:id/questions`, whose limit fits four
  six-megabyte images as base64 (the contract still refuses a fifth or a larger file).
- Event payload: 64 KiB normalized.
- Assistant delta: coalesced for display.
- SSE replay batch: 100 events; subscriber queue: 100 events.
- Question attachment: 4 files, 6 MB each decoded, images only.
- Local command rate: conservative per-route limits.
