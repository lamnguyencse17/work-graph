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
import { buildServer } from "../../src/http/server";
import type { SkillEntry } from "../../src/skills/catalog";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-skills-route-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
});

afterEach(async () => {
  await app.close();
  closeDatabase(database);
  rmSync(directory, { recursive: true, force: true });
});

describe("GET /api/skills", () => {
  it("hands the lane form the skills this install carries", async () => {
    const skills: SkillEntry[] = [
      { name: "humanizer", description: "Cut AI tells.", source: "hermes" },
      { name: "code-review", description: "Review a diff.", source: "claude" },
    ];
    app = buildServer({
      database,
      localToken: undefined,
      allowedOrigin: "http://127.0.0.1:4318",
      logger: false,
      skills: () => skills,
    });
    await app.ready();

    const response = await app.inject({ method: "GET", url: "/api/skills" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ skills });
  });

  it("reports no skills when no crawler is wired rather than failing the form", async () => {
    app = buildServer({
      database,
      localToken: undefined,
      allowedOrigin: "http://127.0.0.1:4318",
      logger: false,
    });
    await app.ready();

    const response = await app.inject({ method: "GET", url: "/api/skills" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ skills: [] });
  });
});
