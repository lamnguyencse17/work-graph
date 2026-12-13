import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Event } from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";
import { EventBroker, type EventSubscriber } from "../src/events";
import { GraphRepository } from "../src/graph/repository";
import { registerSseRoute } from "../src/http/sse";
import { formatEventFrame } from "../src/http/sse-transport";
import { RunRepository } from "../src/runs/repository";
import * as ids from "./support/ids";

/**
 * Phase 8 backpressure slice for `GET /api/events`.
 *
 * Scope: a consumer that is slow, stalled, or gone. Every client here is a raw
 * TCP socket, so TCP backpressure, socket teardown and connection accounting
 * are all part of what is measured.
 *
 * Already covered elsewhere and NOT duplicated here:
 *  - test/http-sse.test.ts: auth, replay-before-live ordering, the 100-frame
 *    replay cap, Last-Event-ID resume after a cap, unknown board 404.
 *  - test/http/sse-transport.test.ts: queue FIFO, capacity overflow closes the
 *    queue, frame formatting.
 *  - test/events/event-broker.test.ts: fanout, unsubscribe idempotence, board
 *    isolation, slow/throwy subscriber isolation at the broker seam.
 *  - test/http-event-commit.test.ts: broadcast happens only after commit.
 *
 * Added here: socket-level slow-consumer behaviour, disconnect cleanup, and
 * replay boundaries the suite does not pin (cross-board cursor, cursor past
 * every stored id, malformed cursor, query/header precedence).
 */

const TOKEN = "sse-backpressure-token";
const CREATED_AT = "2026-11-29T00:00:00.000Z";
const HEARTBEAT_MS = 5_000;
const FRAME_BUDGET_MS = 3_000;
const DRAIN_TIMEOUT_MS = 250;

const directories: string[] = [];
const clients = new Set<SseClient>();

let database: DatabaseHandle;
let graph: GraphRepository;
let runs: RunRepository;
let broker: EventBroker;
let app: FastifyInstance;
let port: number;
let boardId: string;

interface CapturedSubscriber {
  readonly boardId: string;
  readonly real: EventSubscriber;
  enqueueCalls: number;
  bytesAccepted: number;
  idsEnqueued: number[];
  /** enqueueCalls value at the moment the subscriber refused an event. */
  refusedAtCall: number;
  closeCalls: number;
}

/**
 * Wraps `EventBroker.subscribe` so the test owns a proxy for every subscriber
 * the route registers. The proxy is what the broker fans out to, so its call
 * counts are the real "how many events reached this connection" measurement.
 */
function instrumentBroker(target: EventBroker): CapturedSubscriber[] {
  const captured: CapturedSubscriber[] = [];
  const subscribe = target.subscribe.bind(target);

  target.subscribe = ((boardIdArg: string, subscriber: EventSubscriber) => {
    const record: CapturedSubscriber = {
      boardId: boardIdArg,
      real: subscriber,
      enqueueCalls: 0,
      bytesAccepted: 0,
      idsEnqueued: [],
      refusedAtCall: 0,
      closeCalls: 0,
    };
    const proxy: EventSubscriber = {
      enqueue(event: Event) {
        record.enqueueCalls += 1;
        const accepted = subscriber.enqueue(event);
        if (accepted) {
          record.bytesAccepted += formatEventFrame(event).length;
          record.idsEnqueued.push(event.id);
        } else if (record.refusedAtCall === 0) {
          record.refusedAtCall = record.enqueueCalls;
        }
        return accepted;
      },
      close() {
        record.closeCalls += 1;
        subscriber.close();
      },
    };
    captured.push(record);
    return subscribe(boardIdArg, proxy);
  }) as EventBroker["subscribe"];

  return captured;
}

/**
 * Counts intervals the route creates and clears, by handle identity, so a
 * leaked heartbeat is visible after a disconnect.
 */
function trackIntervals() {
  const live = new Set<ReturnType<typeof setInterval>>();
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  globalThis.setInterval = ((
    handler: () => void,
    timeout?: number,
    ...args: unknown[]
  ) => {
    const startInterval = realSetInterval as unknown as (
      callback: () => void,
      delay?: number,
      ...rest: unknown[]
    ) => ReturnType<typeof setInterval>;
    const handle = startInterval(handler, timeout, ...args);
    live.add(handle);
    return handle;
  }) as typeof setInterval;
  globalThis.clearInterval = ((handle?: ReturnType<typeof setInterval>) => {
    if (handle !== undefined) live.delete(handle);
    realClearInterval(handle);
  }) as typeof clearInterval;

  return {
    live,
    restore() {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
    },
  };
}

type TestPayload = Record<string, string | number | boolean>;

function appendEvent(targetBoardId: string, payload: TestPayload = {}): Event {
  const event = runs.appendEvent({
    board_id: ids.boardId(targetBoardId),
    node_id: null,
    run_id: null,
    type: "engine.ready",
    actor_type: "engine",
    actor_id: "engine",
    payload,
  });
  broker.publish(event);
  return event;
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  budgetMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out after ${budgetMs}ms waiting for ${label}`);
    }
    await delay(5);
  }
}

type Frame =
  | { kind: "frame"; id: number; event: string }
  | { kind: "done" }
  | { kind: "timeout" };

interface SseClient {
  readonly socket: net.Socket;
  readonly status: number;
  readonly frames: Array<{ id: number; event: string }>;
  readonly bytesRead: number;
  readonly closed: boolean;
  /** Bounded wait for the next frame; never blocks longer than `budgetMs`. */
  next(budgetMs?: number): Promise<Frame>;
  destroy(): void;
}

/**
 * Raw TCP SSE client. Reads response headers, then either keeps consuming
 * frames (`stalled: false`) or pauses the socket forever (`stalled: true`) so
 * the peer's receive window closes and the server hits real backpressure.
 */
function openClient(
  targetBoardId: string,
  options: {
    stalled?: boolean;
    lastEventId?: number;
    after?: number;
  } = {},
): Promise<SseClient> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.setNoDelay(true);

    const frames: Array<{ id: number; event: string }> = [];
    const waiters = new Set<() => void>();
    let head = "";
    let body = "";
    let bytesRead = 0;
    let headersSeen = false;
    let closed = false;
    let status = 0;

    const wake = () => {
      for (const waiter of [...waiters]) {
        waiters.delete(waiter);
        waiter();
      }
    };

    const parse = () => {
      let boundary = body.indexOf("\n\n");
      while (boundary >= 0) {
        const raw = body.slice(0, boundary);
        body = body.slice(boundary + 2);
        if (!raw.startsWith(":")) {
          const id = Number(raw.match(/^id: (\d+)$/m)?.[1]);
          if (Number.isSafeInteger(id)) {
            frames.push({
              id,
              event: raw.match(/^event: (.+)$/m)?.[1] ?? "",
            });
          }
        }
        boundary = body.indexOf("\n\n");
      }
      wake();
    };

    const client: SseClient = {
      socket,
      get status() {
        return status;
      },
      frames,
      get bytesRead() {
        return bytesRead;
      },
      get closed() {
        return closed;
      },
      async next(budgetMs = FRAME_BUDGET_MS): Promise<Frame> {
        const deadline = Date.now() + budgetMs;
        for (;;) {
          const frame = frames.shift();
          if (frame !== undefined) return { kind: "frame", ...frame };
          if (closed) return { kind: "done" };
          const remaining = deadline - Date.now();
          if (remaining <= 0) return { kind: "timeout" };
          await new Promise<void>((settle) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              waiters.delete(finish);
              settle();
            };
            const timer = setTimeout(finish, remaining);
            waiters.add(finish);
          });
        }
      },
      destroy() {
        socket.destroy();
      },
    };

    clients.add(client);

    const onData = (chunk: Buffer) => {
      bytesRead += chunk.length;
      if (!headersSeen) {
        head += chunk.toString("utf8");
        const headerEnd = head.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        headersSeen = true;
        status = Number(head.slice(9, 12));
        body = head.slice(headerEnd + 4);
        head = "";
        if (options.stalled === true) {
          socket.pause();
          socket.off("data", onData);
          resolve(client);
          return;
        }
        parse();
        resolve(client);
        return;
      }
      body += chunk.toString("utf8");
      parse();
    };

    socket.on("data", onData);
    socket.on("end", () => {
      closed = true;
      wake();
    });
    socket.on("close", () => {
      closed = true;
      wake();
    });
    socket.once("error", (error) => {
      closed = true;
      wake();
      reject(error);
    });
    socket.once("connect", () => {
      const query =
        options.after === undefined ? "" : `&after=${String(options.after)}`;
      socket.write(
        `GET /api/events?board_id=${targetBoardId}${query} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${String(port)}\r\n` +
          `Authorization: Bearer ${TOKEN}\r\n` +
          `Accept: text/event-stream\r\n` +
          (options.lastEventId === undefined
            ? ""
            : `Last-Event-ID: ${String(options.lastEventId)}\r\n`) +
          "\r\n",
      );
    });
  });
}

function connectionCount(): Promise<number> {
  return new Promise((resolve, reject) => {
    app.server.getConnections((error, count) =>
      error === null ? resolve(count) : reject(error),
    );
  });
}

beforeEach(async () => {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-sse-bp-"));
  directories.push(directory);
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  runs = new RunRepository(database);
  broker = new EventBroker();
  const board = graph.createBoard({
    id: ids.boardId("b_backpressure"),
    name: "SSE backpressure",
    goal: "Bound slow consumers.",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  });
  boardId = board.id;
  app = Fastify({ logger: false });
  app.addHook("onRequest", async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });
  registerSseRoute(app, {
    database,
    eventBroker: broker,
    getBoard: (id) => graph.getBoard(id),
    heartbeatMs: HEARTBEAT_MS,
    // A short deadline: the point of the case is that a stalled peer is released,
    // not how long production waits before doing it.
    drainTimeoutMs: DRAIN_TIMEOUT_MS,
  });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  port = Number(new URL(address).port);
});

afterEach(async () => {
  for (const client of clients) client.socket.destroy();
  clients.clear();
  await app.close();
  closeDatabase(database);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("SSE slow consumer (B1)", () => {
  it("bounds a stalled client's buffer and keeps publishing to a healthy one", async () => {
    const captured = instrumentBroker(broker);
    // 60 KiB keeps the serialized payload under the contract's 65536-byte cap
    // while making each frame large enough to fill a socket buffer quickly.
    const payload = { blob: "x".repeat(60 * 1024) };

    // Healthy client: consumes every frame, so any backlog is the server's.
    const healthy = await openClient(boardId);
    expect(healthy.status).toBe(200);

    const stalled = await openClient(boardId, { stalled: true });
    await waitUntil(
      () => captured.length === 2,
      FRAME_BUDGET_MS,
      "two subscribers",
    );
    // Subscription order follows connection order: healthy first, stalled second.
    const healthyRecord = captured[0]!;
    const stalledRecord = captured[1]!;

    const published: number[] = [];
    const publishCap = 300;
    for (let attempt = 0; attempt < publishCap; attempt += 1) {
      published.push(appendEvent(boardId, payload).id);
      // Never publish the next event until the healthy client has read this
      // one, so its own 100-frame queue cannot overflow for pacing reasons.
      await waitUntil(
        () => healthy.frames.length === published.length,
        5_000,
        "healthy client to read the current event",
      );
      // The stalled peer is released either by the queue overflowing or by the
      // drain deadline; both end its subscription, and nothing reaches it after.
      if (stalledRecord.refusedAtCall !== 0) break;
      if (stalledRecord.enqueueCalls < published.length) break;
    }

    // Nothing is delivered to the stalled peer once it stops reading.
    expect(stalledRecord.idsEnqueued.length).toBeLessThan(published.length);
    const callsAtCutoff = stalledRecord.enqueueCalls;
    const acceptedBeforeCutoff = stalledRecord.idsEnqueued.length;
    const bytesBeforeCutoff = stalledRecord.bytesAccepted;

    // The engine must keep serving other clients after dropping the slow one.
    const extra: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      extra.push(appendEvent(boardId, { marker: index }).id);
    }
    await waitUntil(
      () => healthy.frames.length === published.length + extra.length,
      5_000,
      "healthy client to read the post-cutoff events",
    );

    expect(stalledRecord.enqueueCalls).toBe(callsAtCutoff);
    // Which release path ran is the queue's business: overflow closes the queue, a
    // peer that never drains is destroyed by the drain deadline. What matters is that
    // the subscription ended and nothing more reaches it.
    expect(healthy.frames.map((frame) => frame.id)).toEqual([
      ...published,
      ...extra,
    ]);
    expect(healthyRecord.enqueueCalls).toBe(published.length + extra.length);
    expect(healthyRecord.closeCalls).toBe(0);

    const frameSize = formatEventFrame(
      runs.appendEvent({
        board_id: ids.boardId(boardId),
        node_id: null,
        run_id: null,
        type: "engine.ready",
        actor_type: "engine",
        actor_id: "engine",
        payload,
      }),
    ).length;

    process.stdout.write(
      `\n[B1] published=${String(published.length)} ` +
        `stalledAcceptedFrames=${String(acceptedBeforeCutoff)} ` +
        `stalledAcceptedBytes=${String(bytesBeforeCutoff)} ` +
        `frameBytes=${String(frameSize)} ` +
        `stalledRefusedAtCall=${String(stalledRecord.refusedAtCall)} ` +
        `postCutoffDeliveredToStalled=${String(stalledRecord.enqueueCalls - callsAtCutoff)} ` +
        `healthyDelivered=${String(healthy.frames.length)} ` +
        `openConnectionsAfterCutoff=${String(await connectionCount())}\n`,
    );

    stalled.destroy();
    healthy.destroy();
  }, 90_000);

  it("force-releases a socket whose peer stopped reading and never closes", async () => {
    // The route writes until the socket refuses to take more, then waits for a drain
    // that a zero-window peer never sends. The drain deadline destroys that socket, so
    // the connection is released instead of being held until the OS gives up.
    const captured = instrumentBroker(broker);
    const payload = { blob: "x".repeat(60 * 1024) };
    const stalled = await openClient(boardId, { stalled: true });
    await waitUntil(
      () => captured.length === 1,
      FRAME_BUDGET_MS,
      "one subscriber",
    );

    const publishCap = 300;
    for (let attempt = 0; attempt < publishCap; attempt += 1) {
      appendEvent(boardId, payload);
      if (captured[0]!.refusedAtCall !== 0) break;
      await delay(1);
    }
    // The subscription ends when the socket is destroyed, so the next publishes
    // stop reaching it; the connection itself is gone.
    await waitUntil(
      async () => (await connectionCount()) === 0,
      FRAME_BUDGET_MS,
      "the stalled connection to be released",
    );
    // Bounded by the publish loop's own cap, not by a number copied from the queue.
    expect(captured[0]!.enqueueCalls).toBeLessThanOrEqual(publishCap);
    stalled.destroy();
  }, 90_000);
});

describe("SSE disconnect cleanup (B2)", () => {
  it("leaves no subscription or timer behind when a client disconnects mid-stream", async () => {
    const timers = trackIntervals();
    try {
      const captured = instrumentBroker(broker);
      const client = await openClient(boardId);
      expect(client.status).toBe(200);
      appendEvent(boardId);
      expect((await client.next()).kind).toBe("frame");
      await waitUntil(
        () => captured.length === 1,
        FRAME_BUDGET_MS,
        "subscription",
      );
      const record = captured[0]!;
      expect(timers.live.size, "heartbeat interval per connection").toBe(1);

      // Hard disconnect: FIN with no chance to drain.
      client.destroy();
      await waitUntil(
        async () => (await connectionCount()) === 0,
        FRAME_BUDGET_MS,
        "the server to observe the disconnect",
      );

      const callsBefore = record.enqueueCalls;
      for (let index = 0; index < 5; index += 1) {
        appendEvent(boardId, { after: index });
      }

      expect(record.enqueueCalls, "publishes reaching a departed client").toBe(
        callsBefore,
      );
      expect(timers.live.size, "leaked heartbeat after disconnect").toBe(0);

      // The board's subscription set is not wedged: a new client still streams.
      const fresh = await openClient(boardId, { lastEventId: 6 });
      const liveAfterDeparture = appendEvent(boardId, { fresh: true });
      const first = await fresh.next();
      expect(liveAfterDeparture.id).toBe(7);
      expect(first).toMatchObject({ kind: "frame", id: 7 });
      fresh.destroy();
    } finally {
      timers.restore();
    }
  }, 30_000);

  it("closes the subscriber queue when the socket closes", async () => {
    // Unsubscribing alone left the route's `for await (const frame of queue)`
    // parked on a waiter inside SseSubscriberQueue.next(), so a disconnected
    // client kept its async frame, its buffered frames and its waiters array
    // reachable for the life of the process - one per disconnect, forever.
    const captured = instrumentBroker(broker);
    const client = await openClient(boardId);
    appendEvent(boardId);
    expect((await client.next()).kind).toBe("frame");
    await waitUntil(
      () => captured.length === 1,
      FRAME_BUDGET_MS,
      "subscription",
    );

    client.destroy();
    await waitUntil(
      async () => (await connectionCount()) === 0,
      FRAME_BUDGET_MS,
      "the server to observe the disconnect",
    );

    const detached = runs.appendEvent({
      board_id: ids.boardId(boardId),
      node_id: null,
      run_id: null,
      type: "engine.ready",
      actor_type: "engine",
      actor_id: "engine",
      payload: { detached: true },
    });
    expect(captured[0]!.real.enqueue(detached)).toBe(false);
  }, 30_000);
});

describe("SSE replay boundaries (B3)", () => {
  it("resumes a real reconnect with exactly the missed events and no duplicates", async () => {
    for (let index = 0; index < 3; index += 1) appendEvent(boardId);

    const first = await openClient(boardId);
    const firstIds: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const frame = await first.next();
      expect(frame.kind).toBe("frame");
      if (frame.kind === "frame") firstIds.push(frame.id);
    }
    expect(firstIds).toEqual([1, 2, 3]);

    first.destroy();
    await waitUntil(
      async () => (await connectionCount()) === 0,
      FRAME_BUDGET_MS,
      "the server to observe the disconnect",
    );

    appendEvent(boardId);
    appendEvent(boardId);

    const second = await openClient(boardId, { lastEventId: 3 });
    const resumed: number[] = [];
    for (let index = 0; index < 2; index += 1) {
      const frame = await second.next();
      expect(frame.kind).toBe("frame");
      if (frame.kind === "frame") resumed.push(frame.id);
    }
    expect(resumed).toEqual([4, 5]);

    appendEvent(boardId);
    const live = await second.next();
    expect(live).toMatchObject({ kind: "frame", id: 6 });
    second.destroy();
  }, 30_000);

  it("does not replay another board's events when the cursor came from it", async () => {
    const otherBoardId = graph.createBoard({
      id: ids.boardId("b_other"),
      name: "Other",
      goal: "Isolate replay.",
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      allow_decompose: false,
      created_at: CREATED_AT,
      updated_at: CREATED_AT,
    }).id;

    appendEvent(boardId); // id 1 (this board)
    appendEvent(boardId, { second: true }); // id 2 (this board)
    appendEvent(otherBoardId, { foreign: true }); // id 3
    appendEvent(otherBoardId, { foreign: true }); // id 4

    const client = await openClient(boardId, { lastEventId: 2 });
    const local = appendEvent(boardId); // id 5
    const foreign = appendEvent(otherBoardId); // id 6

    expect(await client.next()).toMatchObject({ kind: "frame", id: local.id });

    const stray = await client.next(300);
    expect(stray.kind, "no cross-board frame may arrive").toBe("timeout");
    expect(foreign.id).toBeGreaterThan(local.id);
    client.destroy();
  }, 30_000);

  it("treats a cursor past every stored event as caught up instead of erroring", async () => {
    appendEvent(boardId); // id 1
    appendEvent(boardId); // id 2

    // An id that no longer exists in the table (evicted by retention, or from a
    // database that was reset) must behave like "nothing to replay".
    const client = await openClient(boardId, { lastEventId: 999_999 });
    expect(client.status).toBe(200);
    expect((await client.next(300)).kind).toBe("timeout");

    const live = appendEvent(boardId);
    expect(await client.next()).toMatchObject({ kind: "frame", id: live.id });
    client.destroy();
  }, 30_000);

  it("rejects a cursor that is not a non-negative integer", async () => {
    const client = await openClient(boardId, { lastEventId: Number.NaN });
    // A NaN header value is written as "NaN"; the route must reject it rather
    // than silently treating it as cursor 0.
    expect(client.status).toBe(400);
    client.destroy();
  }, 15_000);

  it("prefers the after query cursor over the header cursor", async () => {
    for (let index = 0; index < 3; index += 1) appendEvent(boardId);

    const client = await openClient(boardId, { after: 2, lastEventId: 0 });
    expect(await client.next()).toMatchObject({ kind: "frame", id: 3 });
    client.destroy();
  }, 15_000);

  it("keeps the live stream open when the backlog is exactly the replay cap", async () => {
    // A page length cannot tell "exactly this many" from "more than this many", so
    // a board with exactly the cap used to hand the client its history and then
    // close the stream: the client lost every live event after it. The query now
    // probes one row past the cap and only the probe decides truncation.
    for (let index = 0; index < 100; index += 1) appendEvent(boardId);

    const client = await openClient(boardId);
    for (let index = 0; index < 100; index += 1) {
      expect((await client.next()).kind).toBe("frame");
    }

    const live = appendEvent(boardId);
    expect(await client.next(2_000)).toMatchObject({
      kind: "frame",
      id: live.id,
    });
    client.destroy();
  }, 30_000);
});
