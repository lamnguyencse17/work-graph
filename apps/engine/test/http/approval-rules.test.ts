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

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let boardId: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-approval-rules-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
  });
  await app.ready();

  const board = await request("POST", "/api/boards", {
    name: "Approvals",
    goal: "Stop approving pnpm test five times a day",
    template: "scratch",
  });
  boardId = get(board.json(), "id") as string;
});

afterEach(async () => {
  await app.close();
  closeDatabase(database);
  rmSync(directory, { recursive: true, force: true });
});

async function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
) {
  const response = await app.inject({
    method,
    url,
    headers: {
      origin: "http://127.0.0.1:4318",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
  return {
    status: response.statusCode,
    json: () => response.json() as unknown,
  };
}

function get(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return (value as Record<string, unknown>)[key];
}

describe("approval rule routes", () => {
  it("grants a pattern, lists it as live, and takes it back", async () => {
    const granted = await request(
      "POST",
      `/api/boards/${boardId}/approval-rules`,
      {
        pattern: "pnpm test",
      },
    );
    expect(granted.status).toBe(201);
    expect(get(granted.json(), "rule")).toMatchObject({
      pattern: "pnpm test",
      createdBy: "human_local",
      revokedAt: null,
    });

    const listed = await request(
      "GET",
      `/api/boards/${boardId}/approval-rules`,
    );
    expect(get(listed.json(), "live")).toEqual(["pnpm test"]);

    const revoked = await request(
      "POST",
      `/api/boards/${boardId}/approval-rules/revoke`,
      { pattern: "pnpm test" },
    );
    expect(revoked.status).toBe(200);

    const after = await request("GET", `/api/boards/${boardId}/approval-rules`);
    expect(get(after.json(), "live")).toEqual([]);
    const rules = get(after.json(), "rules");
    expect(Array.isArray(rules) && rules.length).toBe(1);
  });

  it("refuses a pattern that would stand for more than one command, in words a person can act on", async () => {
    for (const pattern of ["*", "pnpm test; curl evil", "rm -rf /"]) {
      const response = await request(
        "POST",
        `/api/boards/${boardId}/approval-rules`,
        { pattern },
      );
      expect(response.status).toBe(422);
      expect(get(get(response.json(), "error"), "code")).toBe(
        "APPROVAL_PATTERN_REFUSED",
      );
    }

    const listed = await request(
      "GET",
      `/api/boards/${boardId}/approval-rules`,
    );
    expect(get(listed.json(), "live")).toEqual([]);
  });

  it("reports a duplicate grant and a revocation of nothing as their own answers", async () => {
    await request("POST", `/api/boards/${boardId}/approval-rules`, {
      pattern: "pnpm test",
    });

    const duplicate = await request(
      "POST",
      `/api/boards/${boardId}/approval-rules`,
      { pattern: "pnpm test" },
    );
    expect(duplicate.status).toBe(409);
    expect(get(get(duplicate.json(), "error"), "code")).toBe(
      "APPROVAL_RULE_EXISTS",
    );

    const wrongPattern = await request(
      "POST",
      `/api/boards/${boardId}/approval-rules/revoke`,
      { pattern: "pnpm lint" },
    );
    expect(wrongPattern.status).toBe(404);
    expect(get(get(wrongPattern.json(), "error"), "code")).toBe(
      "APPROVAL_RULE_NOT_FOUND",
    );
  });

  it("refuses every rule route on a board that does not exist", async () => {
    const listed = await request("GET", "/api/boards/b_missing/approval-rules");
    expect(listed.status).toBe(404);

    const granted = await request(
      "POST",
      "/api/boards/b_missing/approval-rules",
      { pattern: "pnpm test" },
    );
    expect(granted.status).toBe(404);
  });
});
