import type { Event } from "@work-graph/contracts";
import { eventTypeSchema } from "@work-graph/contracts";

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
      onEvent(JSON.parse(message.data) as Event);
    } catch {
      // A malformed frame is dropped; the next frame keeps the stream going.
    }
  };
  for (const type of eventTypeSchema.options) {
    source.addEventListener(type, handler as EventListener);
  }
  return () => source.close();
}

/**
 * The events that change a run's observable state. This is a hand-kept subset,
 * not a derivation from the contract's event list above: progress frames are a
 * heartbeat inside one state, so the board skips them and reads the graph once
 * per state-changing frame instead. Add a new run or node-executor event here
 * when the board must refresh for it. An interaction is state too: a run that
 * blocks on a dialog changed shape for the human who has to answer it.
 */
const BOARD_STATE_EVENTS: ReadonlySet<Event["type"]> = new Set<Event["type"]>([
  "run.queued",
  "run.started",
  "run.paused",
  "run.resumed",
  "run.retry_scheduled",
  "run.retried",
  "run.recovered",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "run.reclaimed",
  "run.review_refused",
  "run.continued",
  "node.executor_changed",
  "node.reviewer_assigned",
  // A card a person deleted for good leaves the board: another window that is
  // showing it has to read the graph again, or it keeps drawing a card that is gone.
  "node.deleted",
  // A run stopped at a step only a person can take: the card now has a chip and a
  // hand-off the person has to see, and the board is the surface that shows it.
  "node.human_required",
  // A run moves the card: into Running when it starts from a lane that allows it,
  // back when it settles. Both are this frame, and without it the board showed the
  // lane the card left until someone refreshed by hand.
  "node.transition_accepted",
  // A dialog is board state: the run blocks on it, the panel renders it, and the
  // attention inbox counts it. Without these the screen showed nothing until an
  // unrelated run event — a waiting approval was invisible while it waited.
  "interaction.requested",
  "interaction.answered",
  "interaction.approved",
  "interaction.rejected",
  "interaction.expired",
  "interaction.cancelled",
  "interaction.stale",
]);

export function isBoardStateEvent(event: Pick<Event, "type">): boolean {
  return BOARD_STATE_EVENTS.has(event.type);
}
