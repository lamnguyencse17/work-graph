import type { Event } from "@work-graph/contracts";
import { describe, expect, it, vi } from "vitest";
import { EventBroker, type EventSubscriber } from "../../src/events";
import { SseSubscriberQueue } from "../../src/http/sse-transport";
import * as ids from "../support/ids";

function makeEvent(id: number, boardId = "b_1"): Event {
  return {
    id: ids.eventId(id),
    board_id: ids.boardId(boardId),
    node_id: null,
    run_id: null,
    type: "engine.ready",
    actor_type: "engine",
    actor_id: "engine",
    payload: {},
    created_at: "2026-11-29T00:00:00.000Z",
  };
}

function recordingSubscriber() {
  const events: Event[] = [];
  const close = vi.fn();
  const subscriber: EventSubscriber = {
    enqueue(event) {
      events.push(event);
      return true;
    },
    close,
  };
  return { subscriber, events, close };
}

describe("EventBroker", () => {
  it("publishes events synchronously in publication order", () => {
    const broker = new EventBroker();
    const first = recordingSubscriber();
    const second = recordingSubscriber();
    const events = [makeEvent(1), makeEvent(2), makeEvent(3)];
    broker.subscribe("b_1", first.subscriber);
    broker.subscribe("b_1", second.subscriber);

    for (const event of events) {
      broker.publish(event);
    }

    expect(first.events).toEqual(events);
    expect(second.events).toEqual(events);
  });

  it("makes unsubscribe idempotent and stops later delivery", () => {
    const broker = new EventBroker();
    const recording = recordingSubscriber();
    const unsubscribe = broker.subscribe("b_1", recording.subscriber);

    unsubscribe();
    unsubscribe();
    broker.publish(makeEvent(1));

    expect(recording.events).toEqual([]);
    expect(recording.close).not.toHaveBeenCalled();
  });

  it("does not leak events across boards", () => {
    const broker = new EventBroker();
    const firstBoard = recordingSubscriber();
    const secondBoard = recordingSubscriber();
    const firstEvent = makeEvent(1, "b_1");
    const secondEvent = makeEvent(1, "b_2");
    const laterFirstEvent = makeEvent(2, "b_1");
    broker.subscribe("b_1", firstBoard.subscriber);
    broker.subscribe("b_2", secondBoard.subscriber);

    broker.publish(firstEvent);
    broker.publish(secondEvent);
    broker.publish(laterFirstEvent);

    expect(firstBoard.events).toEqual([firstEvent, laterFirstEvent]);
    expect(secondBoard.events).toEqual([secondEvent]);
  });

  it("closes only a slow subscriber when its queue overflows", async () => {
    const broker = new EventBroker();
    const onClose = vi.fn();
    const slow = new SseSubscriberQueue({ capacity: 2, onClose });
    const healthy = recordingSubscriber();
    const events = [makeEvent(1), makeEvent(2), makeEvent(3), makeEvent(4)];
    broker.subscribe("b_1", slow);
    broker.subscribe("b_1", healthy.subscriber);

    broker.publish(events[0]!);
    broker.publish(events[1]!);
    expect(onClose).not.toHaveBeenCalled();
    broker.publish(events[2]!);
    broker.publish(events[3]!);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(healthy.events).toEqual(events);
    await expect(slow[Symbol.asyncIterator]().next()).resolves.toEqual({
      done: true,
      value: undefined,
    });
    expect(slow.enqueue(makeEvent(5))).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("isolates a throwing subscriber from healthy subscribers", () => {
    const broker = new EventBroker();
    const close = vi.fn(() => {
      throw new Error("close failed");
    });
    const broken: EventSubscriber = {
      enqueue() {
        throw new Error("enqueue failed");
      },
      close,
    };
    const healthy = recordingSubscriber();
    const event = makeEvent(1);
    broker.subscribe("b_1", broken);
    broker.subscribe("b_1", healthy.subscriber);

    expect(() => broker.publish(event)).not.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
    expect(healthy.events).toEqual([event]);
  });
});
