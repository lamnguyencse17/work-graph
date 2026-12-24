import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunWorkspace } from "../src/runtime/workspace";
import type { WorkspaceRecord } from "../src/types";
import { linkDirectory } from "./support/symlink";

const roots: string[] = [];

function root(): string {
  const value = mkdtempSync(join(tmpdir(), "work-graph-workspace-"));
  roots.push(value);
  return value;
}

function store() {
  const records: WorkspaceRecord[] = [];
  return {
    records,
    createWorkspace(record: WorkspaceRecord): WorkspaceRecord {
      records.push(record);
      return record;
    },
  };
}

afterEach(() => {
  for (const path of roots.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe("createRunWorkspace", () => {
  it("creates a contained run directory and durable workspace record", () => {
    const workspaceRoot = root();
    const workspaceStore = store();

    const workspace = createRunWorkspace({
      workspaceRoot,
      boardId: "b_1",
      nodeId: "n_1",
      runId: 7,
      now: "2026-11-29T12:00:00.000Z",
      store: workspaceStore,
    });

    expect(workspace).toEqual({
      id: "w_7",
      board_id: "b_1",
      node_id: "n_1",
      path: join(realpathSync(workspaceRoot), "b_1", "n_1", "run-7"),
      status: "active",
      created_at: "2026-11-29T12:00:00.000Z",
      updated_at: "2026-11-29T12:00:00.000Z",
    });
    expect(statSync(workspace.path).isDirectory()).toBe(true);
    expect(workspaceStore.records).toEqual([workspace]);
  });

  it("rejects path separators in graph identifiers", () => {
    const workspaceStore = store();

    expect(() =>
      createRunWorkspace({
        workspaceRoot: root(),
        boardId: "../escape",
        nodeId: "n_1",
        runId: 7,
        now: "2026-11-29T12:00:00.000Z",
        store: workspaceStore,
      }),
    ).toThrow("boardId must be a safe path segment");
    expect(workspaceStore.records).toEqual([]);
  });

  it("rejects invalid run identifiers", () => {
    expect(() =>
      createRunWorkspace({
        workspaceRoot: root(),
        boardId: "b_1",
        nodeId: "n_1",
        runId: 0,
        now: "2026-11-29T12:00:00.000Z",
        store: store(),
      }),
    ).toThrow("runId must be a positive integer");
  });

  it("does not treat a symlinked workspace root as permission to escape it", () => {
    const parent = root();
    const outside = root();
    const workspaceRoot = join(parent, "root");
    linkDirectory(outside, workspaceRoot);
    const workspace = createRunWorkspace({
      workspaceRoot,
      boardId: "b_1",
      nodeId: "n_1",
      runId: 7,
      now: "2026-11-29T12:00:00.000Z",
      store: store(),
    });

    expect(realpathSync(workspace.path).startsWith(realpathSync(outside))).toBe(
      true,
    );
    expect(statSync(workspace.path).isDirectory()).toBe(true);
  });
});
