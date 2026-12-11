# Work Graph - Event Contract

## Envelope

Every normalized event has:

    {
      "id": 123,
      "board_id": "b_...",
      "node_id": "n_...",
      "run_id": 42,
      "type": "tool.finished",
      "actor_type": "worker",
      "actor_id": "run_42",
      "payload": {},
      "created_at": "2026-11-27T12:00:00Z"
    }

`node_id` and `run_id` may be null when the event is board-scoped. `actor_type` and `actor_id` are always present.

## Event types

Run lifecycle:

- run.queued
- run.started
- run.progress
- run.paused
- run.resumed
- run.retry_scheduled
- run.retried
- run.recovered
- run.completed
- run.failed
- run.cancelled
- run.reclaimed

Agent activity:

- assistant.message.delta
- assistant.message.completed
- tool.started
- tool.finished
- file.changed
- check.finished
- artifact.created
- usage.recorded

Workflow:

- node.created
- node.updated
- node.deleted
- node.executor_changed
- node.reviewer_assigned
- node.transition_proposed
- node.transition_accepted
- node.transition_rejected
- node.invalidated
- node.reopened
- edge.created
- edge.removed
- policy.versioned

Interaction:

- interaction.requested
- interaction.answered
- interaction.approved
- interaction.rejected
- interaction.expired
- interaction.cancelled
- interaction.stale
- question.settled

A question beside a card is not an interaction: nothing waits on it and no run reads
it, so it is not in `interaction.*`. `question.settled` carries `{question_id, status}`
and nothing else — the answer is already in the row when it is sent, and the event
only tells a screen there is something new to read.

System:

- engine.ready
- engine.warning
- engine.error

## Ordering

- IDs are monotonic per board.
- Events are immutable.
- A state-changing event is committed before it is broadcast.
- Clients apply events idempotently by ID.
- Snapshot responses include the latest event ID so the client can open SSE at the correct cursor.

## SSE behavior

Request:

    GET /api/events?board_id=b_...&after=123

Response:

    Content-Type: text/event-stream
    Cache-Control: no-cache, no-transform
    X-Accel-Buffering: no

Each frame contains one normalized event. Idle heartbeat comments keep the connection alive.

Reconnection uses Last-Event-ID. The engine replays missed events from SQLite before streaming live events. Replay is capped at 100 events per connection; a full batch closes the stream so the client reconnects from the last received id. Live subscribers have a 100-event queue and slow consumers are disconnected.

## Provider normalization

Adapters translate provider-specific activity into this vocabulary. They must not invent progress or completion.

Run events include immutable platform and model snapshots. Activated provider runs may also include `provider_version`, `provider_profile`, `provider_name`, and `provider_capabilities`; these identify the exact runtime used without storing credentials. `run.queued` also carries the attempt and retry-policy snapshot so later node edits cannot change retry behavior for that run. Retry events include retryability, strategy, attempt, and the prior run id. Reviewer events include the reviewer profile and review target. Interaction events include the interaction id. Completed run events include a summary; Hermes uses the bounded terminal `result.text`, while other providers retain the generic completion summary. Failed run events include a structured error.

Provider `session` output is control data, not an event. The supervisor persists a non-empty session id only when the writing provider still owns an unexpired running lease and no different session was already pinned. Hermes emits it once from `system/init` and requires the terminal `result` to carry the same id; conflicting ids reject the stream. Provider `completion` output is also control data: it supplies the bounded `run.completed` summary without creating a separate event.

A provider result is terminal only when the provider emits a terminal result or the adapter proves the process ended and classifies the exit. Hermes Tier 2 requires a terminal `result`; a clean process exit without one is `invalid_provider_stream`.

Text deltas may be coalesced for display, but durable completion events remain authoritative.

## Raw streams

Raw provider output is stored locally for diagnostics. It is not part of the public event contract and must not be rendered as trusted HTML. Hermes stores `brief.txt` and `stream.jsonl` under `<WORK_GRAPH_HERMES_RAW_ROOT>/<run-id>/` (default `<data-root>/provider-runs/<run-id>/`), outside the run workspace. The transcript is bounded at 8 MiB and each stdout line at 64 KiB.

## Size and redaction

- Assistant deltas are bounded per frame.
- Tool output is summarized and truncated for live display.
- Full output remains in the raw stream or artifact when needed.
- Normalized events and database fields reject or redact secrets before persistence and broadcast.
- Raw provider streams are sensitive local diagnostics; they are not redacted by the adapter and must not be published or rendered as trusted HTML.
- Local paths are masked in notification payloads.

## Consumer rules

The UI may derive:

- live card activity
- run status
- board counts
- graph state badges
- attention inbox
- cost and usage summaries

The UI must not infer completion from token activity or a clean process exit alone.
