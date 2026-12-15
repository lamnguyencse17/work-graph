import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";
import { EventBroker } from "../src/events";
import { GraphRepository } from "../src/graph/repository";
import { registerSseRoute, SSE_REPLAY_LIMIT } from "../src/http/sse";
import { queueCapacityFor } from "../src/http/sse-transport";
import { RunRepository } from "../src/runs/repository";
import * as ids from "./support/ids";

const TOKEN = "sse-test-token";
const CREATED_AT = "2026-11-29T00:00:00.000Z";
const directories: string[] = [];
const controllers = new Set<AbortController>();

let database: DatabaseHandle;
let graph: GraphRepository;
let runs: RunRepository;
let broker: EventBroker;
let app: FastifyInstance;
let baseUrl: string;
let boardId: string;

function appendEvent(id: number) {
  const event = runs.appendEvent({
    board_id: ids.boardId(boardId),
    node_id: null,
    run_id: null,
    type: "engine.ready",
    actor_type: "engine",
    actor_id: "engine",
    payload: { sequence: id },
  });
  broker.publish(event);
  return event;
}

async function openStream(after?: number, lastEventId?: number) {
  const controller = new AbortController();
  controllers.add(controller);
  const query = after === undefined ? "" : `&after=${after}`;
  const response = await fetch(
    `${baseUrl}/api/events?board_id=${boardId}${query}`,
    {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        ...(lastEventId === undefined
          ? {}
          : { "last-event-id": String(lastEventId) }),
      },
      signal: controller.signal,
    },
  );
  return { response, controller };
}

async function readFrame(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  buffered: { value: string },
): Promise<{ id: number; event: string; data: unknown } | null> {
  for (;;) {
    const boundary = buffered.value.indexOf("\n\n");
    if (boundary >= 0) {
      const frame = buffered.value.slice(0, boundary);
      buffered.value = buffered.value.slice(boundary + 2);
      if (frame.startsWith(":")) continue;
      const id = Number(frame.match(/^id: (\d+)$/m)?.[1]);
      if (!Number.isSafeInteger(id)) continue;
      const event = frame.match(/^event: (.+)$/m)?.[1] ?? "";
      const data = JSON.parse(
        frame.match(/^data: (.+)$/m)?.[1] ?? "null",
      ) as unknown;
      return { id, event, data };
    }
    const chunk = await reader.read();
    if (chunk.done) return null;
    buffered.value += decoder.decode(chunk.value, { stream: true });
  }
}

beforeEach(async () => {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-sse-"));
  directories.push(directory);
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  runs = new RunRepository(database);
  broker = new EventBroker();
  const board = graph.createBoard({
    id: ids.boardId("b_sse"),
    name: "SSE",
    goal: "Verify durable streaming.",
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
    heartbeatMs: 10,
  });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  baseUrl = address;
});

afterEach(async () => {
  for (const controller of controllers) controller.abort();
  controllers.clear();
  await app.close();
  closeDatabase(database);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("GET /api/events", () => {
  it("requires authentication", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/events?board_id=${boardId}`,
    });
    expect(response.statusCode).toBe(401);
  });

  it("replays durable events before delivering newly published events", async () => {
    appendEvent(1);
    appendEvent(2);
    const { response, controller } = await openStream(0);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const buffered = { value: "" };

    await expect(readFrame(reader, decoder, buffered)).resolves.toMatchObject({
      id: 1,
      event: "engine.ready",
    });
    await expect(readFrame(reader, decoder, buffered)).resolves.toMatchObject({
      id: 2,
      event: "engine.ready",
    });
    appendEvent(3);
    await expect(readFrame(reader, decoder, buffered)).resolves.toMatchObject({
      id: 3,
      event: "engine.ready",
    });
    controller.abort();
  });

  it("caps replay batches and resumes from Last-Event-ID", async () => {
    for (let id = 1; id <= 101; id += 1) appendEvent(id);
    const first = await openStream(undefined, 0);
    const reader = first.response.body!.getReader();
    const decoder = new TextDecoder();
    const buffered = { value: "" };
    const ids: number[] = [];
    for (let index = 0; index < 100; index += 1) {
      const frame = await readFrame(reader, decoder, buffered);
      expect(frame).not.toBeNull();
      ids.push(frame!.id);
    }
    expect(ids).toEqual(Array.from({ length: 100 }, (_, index) => index + 1));
    await expect(reader.read()).resolves.toMatchObject({ done: true });

    const second = await openStream(undefined, 100);
    const secondReader = second.response.body!.getReader();
    await expect(
      readFrame(secondReader, new TextDecoder(), { value: "" }),
    ).resolves.toMatchObject({ id: 101 });
    second.controller.abort();
  });

  it("delivers a full replay page and the live event behind it", async () => {
    // The queue holds the whole page before its consumer starts, so a capacity equal
    // to the page closed the connection the moment one live event arrived — and a
    // larger replay limit would have delivered nothing at all.
    for (let id = 1; id <= SSE_REPLAY_LIMIT; id += 1) appendEvent(id);
    const { response, controller } = await openStream(0);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const buffered = { value: "" };

    appendEvent(SSE_REPLAY_LIMIT + 1);
    const ids: number[] = [];
    while (ids.length < SSE_REPLAY_LIMIT + 1) {
      const frame = await readFrame(reader, decoder, buffered);
      expect(frame).not.toBeNull();
      ids.push(frame!.id);
    }
    expect(ids).toEqual(
      Array.from({ length: SSE_REPLAY_LIMIT + 1 }, (_, index) => index + 1),
    );
    // The behavioural assertion above is the contract; this pins the derivation so a
    // future edit that shrinks the headroom to zero fails here, by name.
    expect(queueCapacityFor(SSE_REPLAY_LIMIT)).toBeGreaterThan(
      SSE_REPLAY_LIMIT,
    );
    controller.abort();
  });

  it("rejects an unknown board", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/events?board_id=b_missing",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.statusCode).toBe(404);
  });
});
