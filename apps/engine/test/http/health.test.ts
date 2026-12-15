import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { EventBroker } from "../../src/events";
import { buildServer } from "../../src/http/server";
import type { SupervisorHealth } from "../../src/runtime/supervisor";

/**
 * `GET /health` has to be able to say "no".
 *
 * The route it replaced answered `{status: "ok"}` whatever had happened to the
 * process, so a wedged supervisor and a lost database both read as ready. Each
 * case here breaks exactly one surface and expects a `503`, with the broken
 * surface named in the body.
 */

const LOCAL_TOKEN = "health-test-token";
const ALLOWED_ORIGIN = "http://127.0.0.1:4318";
const NOW = "2026-12-14T00:00:00.000Z";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let broker: EventBroker;

function supervisorHealth(
  overrides: Partial<SupervisorHealth> = {},
): SupervisorHealth {
  return {
    owner: "engine_health",
    running: true,
    active_runs: 0,
    stalled_runs: 0,
    last_sweep_at: NOW,
    ...overrides,
  };
}

function build(
  options: {
    readonly supervisor?: () => SupervisorHealth | null;
    readonly walBytesLimit?: number;
    readonly database?: DatabaseHandle;
  } = {},
): FastifyInstance {
  return buildServer({
    database: options.database ?? database,
    localToken: LOCAL_TOKEN,
    allowedOrigin: ALLOWED_ORIGIN,
    eventBroker: broker,
    logger: false,
    clock: () => NOW,
    ...(options.supervisor === undefined
      ? {}
      : { supervisorHealth: options.supervisor }),
    ...(options.walBytesLimit === undefined
      ? {}
      : { walBytesLimit: options.walBytesLimit }),
  });
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-health-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  broker = new EventBroker();
  app = build();
  await app.ready();
});

afterEach(async () => {
  await app.close();
  closeDatabase(database);
  rmSync(directory, { recursive: true, force: true });
});

describe("GET /health", () => {
  it("reports every surface when the engine is working", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      status: "ok",
      engine: "ready",
      database: { ok: true, error: null },
      supervisor: null,
      active_runs: 0,
      stalled_runs: 0,
      open_sse_streams: 0,
    });
    expect(body.wal_bytes).toBeGreaterThanOrEqual(0);
  });

  it("answers 503 when SQLite cannot be probed, and says why", async () => {
    const broken = openDatabase(join(directory, "broken.sqlite"));
    closeDatabase(broken);
    const brokenApp = build({ database: broken });
    try {
      const response = await brokenApp.inject({
        method: "GET",
        url: "/health",
      });
      const body = response.json();

      expect(response.statusCode).toBe(503);
      expect(body.status).toBe("unhealthy");
      expect(body.database.ok).toBe(false);
      expect(typeof body.database.error).toBe("string");
      // Listening is not the same as working: the supervisor is still reported.
      expect(body.supervisor).toBeNull();
    } finally {
      await brokenApp.close();
    }
  });

  it("answers 503 when the supervisor has stopped sweeping", async () => {
    // 45s of no sweep: three missed idle sweeps, which is a loop that is wedged
    // rather than a moment with nothing to do.
    const wedged = build({
      supervisor: () =>
        supervisorHealth({ last_sweep_at: "2026-12-13T23:58:00.000Z" }),
    });
    try {
      const response = await wedged.inject({ method: "GET", url: "/health" });
      const body = response.json();

      expect(response.statusCode).toBe(503);
      expect(body.status).toBe("unhealthy");
      expect(body.supervisor.ok).toBe(false);
      expect(body.supervisor.sweep_age_ms).toBe(120_000);
      expect(body.supervisor.owner).toBe("engine_health");
    } finally {
      await wedged.close();
    }
  });

  it("stays healthy while a run is merely stalled, and says how many", async () => {
    // A stalled run is a fact a person needs and a watchdog should not kill the
    // process over: the engine is sweeping, and one slow provider is not a wedge.
    const stalled = build({
      supervisor: () => supervisorHealth({ active_runs: 2, stalled_runs: 1 }),
    });
    try {
      const response = await stalled.inject({ method: "GET", url: "/health" });
      const body = response.json();

      expect(response.statusCode).toBe(200);
      expect(body.active_runs).toBe(2);
      expect(body.stalled_runs).toBe(1);
    } finally {
      await stalled.close();
    }
  });

  it("answers 503 when the write-ahead log has grown past its ceiling", async () => {
    // Any WAL at all is larger than one byte, so a one-byte ceiling is broken by
    // the database having been written to — which is what a WAL that never
    // checkpoints looks like from here.
    database.sqlite
      .prepare(
        "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
      )
      .run("b_health", "Health", "Goal", NOW, NOW);
    const limited = build({ walBytesLimit: 1 });
    try {
      const response = await limited.inject({ method: "GET", url: "/health" });
      const body = response.json();

      expect(body.wal_bytes).toBeGreaterThan(1);
      expect(response.statusCode).toBe(503);
      expect(body.status).toBe("unhealthy");
    } finally {
      await limited.close();
    }
  });

  it("counts the event streams this process is holding", async () => {
    const first = app;
    broker.subscribe("b_health", { enqueue: () => true, close: () => {} });
    broker.subscribe("b_health", { enqueue: () => true, close: () => {} });

    const response = await first.inject({ method: "GET", url: "/health" });

    expect(response.json().open_sse_streams).toBe(2);
  });
});
