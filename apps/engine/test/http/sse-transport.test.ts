import type { Event } from "@work-graph/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  formatEventFrame,
  formatHeartbeat,
  SseSubscriberQueue,
} from "../../src/http/sse-transport";
import * as ids from "../support/ids";

function makeEvent(id: number): Event {
  return {
    id: ids.eventId(id),
    board_id: ids.boardId("b_1"),
    node_id: null,
    run_id: null,
    type: "engine.ready",
    actor_type: "engine",
    actor_id: "engine",
    payload: {},
    created_at: "2026-11-29T00:00:00.000Z",
  };
}

describe("SseSubscriberQueue", () => {
  it("wakes a waiting consumer and yields frames in FIFO order", async () => {
    const queue = new SseSubscriberQueue({ capacity: 2 });
    const iterator = queue[Symbol.asyncIterator]();
    const firstEvent = makeEvent(1);
    const secondEvent = makeEvent(2);
    const firstFrame = iterator.next();

    expect(queue.enqueue(firstEvent)).toBe(true);
    await expect(firstFrame).resolves.toEqual({
      done: false,
      value: formatEventFrame(firstEvent),
    });

    expect(queue.enqueue(secondEvent)).toBe(true);
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: formatEventFrame(secondEvent),
    });

    queue.close();
    queue.close();
    await expect(iterator.next()).resolves.toEqual({
      done: true,
      value: undefined,
    });
  });

  it("finishes gracefully after draining queued frames", async () => {
    const queue = new SseSubscriberQueue();
    const event = makeEvent(8);
    queue.enqueue(event);
    queue.finish();
    const iterator = queue[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: formatEventFrame(event),
    });
    await expect(iterator.next()).resolves.toEqual({
      done: true,
      value: undefined,
    });
  });

  it("closes only the queue that exceeds its capacity", async () => {
    const onClose = vi.fn();
    const queue = new SseSubscriberQueue({ capacity: 1, onClose });
    const iterator = queue[Symbol.asyncIterator]();

    expect(queue.enqueue(makeEvent(1))).toBe(true);
    expect(queue.enqueue(makeEvent(2))).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    await expect(iterator.next()).resolves.toEqual({
      done: true,
      value: undefined,
    });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid capacity %s",
    (capacity) => {
      expect(() => new SseSubscriberQueue({ capacity })).toThrowError(
        "capacity must be a positive integer",
      );
    },
  );
});

describe("SSE frame helpers", () => {
  it("formats one normalized event as an SSE frame", () => {
    const event = makeEvent(7);

    expect(formatEventFrame(event)).toBe(
      `id: 7\nevent: engine.ready\ndata: ${JSON.stringify(event)}\n\n`,
    );
  });

  it("formats an idle heartbeat comment", () => {
    expect(formatHeartbeat()).toBe(": heartbeat\n\n");
  });
});
