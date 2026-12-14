import type { Event } from "@work-graph/contracts";
import { eventSchema, eventTypeSchema } from "@work-graph/contracts";

/**
 * Opens the board stream and forwards every event the contract defines. Named
 * SSE frames do not reach `onmessage`, so listeners are derived from the
 * contract's own event list rather than a hand-kept subset.
 *
 * The URL deliberately carries no `after` cursor: EventSource resends its
 * `Last-Event-ID` on reconnect, the engine replays from there, and a client
 * cursor can never restart at zero and stall behind the replay batch limit.
 */
export type StreamSubscriber = (
  boardId: string,
  onEvent: (event: Event) => void,
) => () => void;

export function openBoardStream(
  boardId: string,
  onEvent: (event: Event) => void,
): () => void {
  const source = new EventSource(
    `/api/engine/events?board_id=${encodeURIComponent(boardId)}`,
  );
  const handler = (message: MessageEvent<string>): void => {
    try {
      // Parsed against the contract, because a frame is untrusted input: the
      // engine is the only writer, but a version skew or a truncated replay would
      // otherwise reach the board as an object with the fields it expects
      // missing. A frame that is not an event is dropped and the next one keeps
      // the stream going — one bad frame must not tear down a live connection.
      const parsed = eventSchema.safeParse(JSON.parse(message.data));
      if (parsed.success) onEvent(parsed.data);
    } catch {
      // Not JSON at all: same treatment, one frame lost.
    }
  };
  for (const type of eventTypeSchema.options) {
    source.addEventListener(type, handler as EventListener);
  }
  return () => source.close();
}

/**
 * The events that change a run's observable state, one entry per event the
 * contract defines.
 *
 * A `Record<Event["type"], boolean>` rather than a set of the interesting ones:
 * a set made the answer for every other event "no", silently, so a new event
 * that moved a card could be added to the contract and the board would keep
 * drawing the shape it left. Here a new event fails the type check until
 * somebody decides.
 *
 * `false` is a real decision, not an omission. Progress frames are a heartbeat
 * inside one state, so the board reads the graph once per state change rather
 * than once per token; console, tool and usage frames are the same. Everything
 * that moves a card, starts or settles a run, or asks a person for something is
 * state — an interaction is state too, because a run blocked on a dialog has a
 * different shape for the human who has to answer it.
 */
const BOARD_STATE_EVENTS: Readonly<Record<Event["type"], boolean>> = {
  "run.queued": true,
  "run.started": true,
  "run.progress": false,
  "run.paused": true,
  "run.resumed": true,
  "run.retry_scheduled": true,
  "run.retried": true,
  "run.recovered": true,
  "run.completed": true,
  "run.failed": true,
  "run.cancelled": true,
  "run.reclaimed": true,
  // A stalled run is drawn with a warning: the card is unchanged, but the person
  // looking at it needs to know nothing is coming.
  "run.stalled": true,
  "run.review_refused": true,
  "run.continued": true,
  "run.command.accepted": false,
  "run.command.applied": false,
  "assistant.message.delta": false,
  "assistant.message.completed": false,
  "tool.started": false,
  "tool.finished": false,
  "file.changed": false,
  "check.finished": false,
  "artifact.created": false,
  "usage.recorded": false,
  "node.created": false,
  "node.updated": false,
  "node.executor_changed": true,
  "node.reviewer_assigned": true,
  "node.transition_proposed": false,
  "node.transition_accepted": true,
  "node.transition_rejected": false,
  "node.invalidated": false,
  "node.reopened": false,
  "node.deleted": true,
  "node.human_required": true,
  "edge.created": false,
  "edge.removed": false,
  "policy.versioned": false,
  "interaction.requested": true,
  "interaction.answered": true,
  "interaction.approved": true,
  // An approval a standing rule gave is state for the same reason a person's is:
  // the run leaves waiting and the card has to be told.
  "interaction.auto_approved": true,
  "interaction.rejected": true,
  "interaction.expired": true,
  "interaction.cancelled": true,
  "interaction.stale": true,
  "question.settled": false,
  "engine.ready": false,
  "engine.warning": false,
  "engine.error": false,
};

export function isBoardStateEvent(event: Pick<Event, "type">): boolean {
  return BOARD_STATE_EVENTS[event.type];
}
