import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";
import { EventBroker } from "../src/events";
import { buildBoardStages } from "../src/graph/board-templates";
import { GraphRepository } from "../src/graph/repository";
import { buildServer } from "../src/http/server";
import type { FastifyInstance } from "fastify";
import * as ids from "./support/ids";

const TOKEN = "event-commit-token";
const ORIGIN = "http://127.0.0.1:4318";
const NOW = "2026-11-29T00:00:00.000Z";
const directories: string[] = [];

let handle: DatabaseHandle;
let observer: Database.Database;
let app: FastifyInstance;
let boardId: string;
let visible: boolean[];

beforeEach(async () => {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-event-commit-"));
  directories.push(directory);
  const path = join(directory, "work-graph.sqlite");
  handle = openDatabase(path);
  observer = new Database(path, { readonly: true });
  const graph = new GraphRepository(handle);
  boardId = graph.createBoard({
    id: ids.boardId("b_commit"),
    name: "Commit ordering",
    goal: "Verify event commit ordering",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: NOW,
    updated_at: NOW,
  }).id;
  for (const stage of buildBoardStages(boardId, "default", undefined, NOW)) {
    graph.createStageNode(stage);
  }
  const broker = new EventBroker();
  visible = [];
  broker.subscribe(boardId, {
    enqueue(event) {
      visible.push(
        observer.prepare("select id from events where id = ?").get(event.id) !==
          undefined,
      );
      return true;
    },
    close() {},
  });
  app = buildServer({
    database: handle,
    localToken: TOKEN,
    allowedOrigin: ORIGIN,
    eventBroker: broker,
    logger: false,
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  observer.close();
  closeDatabase(handle);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("HTTP event commit ordering", () => {
  it("broadcasts node creation only after a second connection can read it", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/nodes",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        board_id: boardId,
        stage_node_id: `c_${boardId}_triage`,
        title: "Committed before broadcast",
        body: "Verify commit ordering",
      },
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(visible).toEqual([true]);
  });
});
