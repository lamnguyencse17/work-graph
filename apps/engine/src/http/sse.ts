import { and, asc, eq, gt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { idSchema, type Event } from "@work-graph/contracts";
import type { DatabaseHandle } from "../db/client";
import { mapEvent } from "../db/mappers";
import { events } from "../db/schema";
import { EventBroker } from "../events";
import {
  DEFAULT_DRAIN_TIMEOUT_MS,
  formatHeartbeat,
  queueCapacityFor,
  SseSubscriberQueue,
  writeFrame,
} from "./sse-transport";
import { notFound, validationError } from "./errors";

/**
 * How many events one reconnect replays from the log. It belongs here because the
 * route is what pages the log; the transport is told the capacity it implies.
 */
export const SSE_REPLAY_LIMIT = 100;
const DEFAULT_HEARTBEAT_MS = 15_000;

const querySchema = z.object({
  board_id: idSchema,
  after: z.coerce.number().int().nonnegative().optional(),
});

export interface SseRouteOptions {
  readonly database: DatabaseHandle;
  readonly eventBroker: EventBroker;
  readonly getBoard: (id: string) => unknown;
  readonly heartbeatMs?: number;
  /**
   * How long one frame may wait for a peer that has stopped reading before the
   * connection is destroyed. Without a deadline a stalled peer held its socket, its
   * queue and its heartbeats until the OS gave up.
   */
  readonly drainTimeoutMs?: number;
}

function replayEvents(
  database: DatabaseHandle,
  boardId: string,
  after: number,
): Event[] {
  return (
    database.orm
      .select()
      .from(events)
      .where(and(eq(events.boardId, boardId), gt(events.id, after)))
      .orderBy(asc(events.id))
      // One more than we are willing to send, so a full page can be told apart from
      // a truncated one: a board with exactly the limit of events still has a live
      // stream behind it, and closing there cut the client off mid-history.
      .limit(SSE_REPLAY_LIMIT + 1)
      .all()
      .map(mapEvent)
  );
}

export function registerSseRoute(
  app: FastifyInstance,
  options: SseRouteOptions,
): void {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  if (!Number.isInteger(heartbeatMs) || heartbeatMs <= 0) {
    throw new Error("heartbeatMs must be a positive integer.");
  }
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  if (!Number.isInteger(drainTimeoutMs) || drainTimeoutMs <= 0) {
    throw new Error("drainTimeoutMs must be a positive integer.");
  }

  app.get("/api/events", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      throw validationError(
        "Invalid event stream query.",
        parsed.error.issues.map((issue) => ({
          path: issue.path.map(String),
          message: issue.message,
        })),
      );
    }
    const headerCursor = request.headers["last-event-id"];
    const after =
      parsed.data.after ??
      (headerCursor === undefined ? 0 : Number(headerCursor));
    if (!Number.isSafeInteger(after) || after < 0) {
      throw validationError("Invalid event stream cursor.", [
        {
          path: ["last-event-id"],
          message: "Last-Event-ID must be a non-negative integer.",
        },
      ]);
    }
    const board = options.getBoard(parsed.data.board_id);
    if (board === null || board === undefined) {
      throw notFound("board", parsed.data.board_id);
    }

    reply.hijack();
    const socket = reply.raw;
    let unsubscribe: () => void = () => {};
    let cleaned = false;

    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      unsubscribe();
      // Closing the queue is what ends the route's `for await`; unsubscribing
      // alone leaves that loop parked on a waiter with this client's buffered
      // frames still reachable after the socket is gone.
      queue.close();
      if (heartbeat !== undefined) clearInterval(heartbeat);
      socket.off("close", cleanup);
      socket.off("error", cleanup);
    };
    const queue = new SseSubscriberQueue({
      capacity: queueCapacityFor(SSE_REPLAY_LIMIT),
      onClose: () => {
        cleanup();
        socket.end();
      },
    });
    unsubscribe = options.eventBroker.subscribe(parsed.data.board_id, queue);
    socket.on("close", cleanup);
    // A failed write is a disconnect with no close of its own. Listening for it
    // is what removes the subscriber and stops the heartbeat, instead of leaving
    // both alive for the life of the process.
    socket.on("error", cleanup);

    const replay = replayEvents(options.database, parsed.data.board_id, after);
    // The extra row is the truncation probe, not a frame: sending it would replay
    // past the window the client asked to resume from.
    const truncated = replay.length > SSE_REPLAY_LIMIT;
    for (const event of truncated
      ? replay.slice(0, SSE_REPLAY_LIMIT)
      : replay) {
      if (!queue.enqueue(event)) break;
    }
    if (truncated) queue.finish();

    socket.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    socket.write("retry: 1000\n\n");
    const heartbeat = setInterval(() => {
      if (!socket.destroyed && socket.writableNeedDrain === false) {
        socket.write(formatHeartbeat());
      }
    }, heartbeatMs);
    heartbeat.unref();

    void (async () => {
      try {
        for await (const frame of queue) {
          if (!(await writeFrame(socket, frame, drainTimeoutMs))) break;
        }
      } finally {
        cleanup();
        socket.end();
      }
    })();
  });
}
