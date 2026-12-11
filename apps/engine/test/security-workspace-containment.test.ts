import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createRunWorkspace,
  validateRunWorkspace,
} from "../src/runtime/workspace";

/**
 * The workspace boundary is the only thing standing between a provider child and
 * the rest of the machine: a run gets a directory, and every path the engine
 * accepts for it must resolve inside that directory. Two cases were unproven —
 * a path that walks out with `..`, and a symlink inside the root that leaves it —
 * and both are the shape a provider would actually reach for.
 */
describe("workspace containment", () => {
  let root = "";

  beforeEach(() => {
    root = resolve(mkdtempSync(join(tmpdir(), "wg-contain-")));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const BOARD_ID = "b_contain";
  const NODE_ID = "n_contain";

  function seededWorkspace(): { path: string } {
    const created = createRunWorkspace({
      workspaceRoot: join(root, "workspaces"),
      boardId: BOARD_ID,
      nodeId: NODE_ID,
      runId: 1,
      now: "2026-12-01T00:00:00.000Z",
      store: {
        createWorkspace: (workspace) => workspace,
      },
    });
    return { path: created.path };
  }

  it("refuses a run directory that sits outside the configured root", () => {
    seededWorkspace();
    const outside = join(root, "elsewhere");
    mkdirSync(outside, { recursive: true });

    expect(() =>
      validateRunWorkspace({
        workspaceRoot: join(root, "workspaces"),
        boardId: BOARD_ID,
        nodeId: NODE_ID,
        path: outside,
      }),
    ).toThrow(/escapes the configured root/);
  });

  it("refuses a symlink inside the root that resolves outside it", () => {
    const workspace = seededWorkspace();
    const outside = join(root, "target");
    mkdirSync(outside, { recursive: true });
    // The path looks contained and only the resolved target leaves the root, which
    // is why containment is checked after `realpathSync`.
    const link = join(workspace.path, "escape");
    symlinkSync(outside, link);

    expect(() =>
      validateRunWorkspace({
        workspaceRoot: join(root, "workspaces"),
        boardId: BOARD_ID,
        nodeId: NODE_ID,
        path: link,
      }),
    ).toThrow(/escapes the configured root|symlink/);
  });

  it("refuses a node id that walks up the tree", () => {
    expect(() =>
      createRunWorkspace({
        workspaceRoot: join(root, "workspaces"),
        boardId: BOARD_ID,
        nodeId: "../../etc",
        runId: 1,
        now: "2026-12-01T00:00:00.000Z",
        store: { createWorkspace: (workspace) => workspace },
      }),
    ).toThrow(/safe path segment/);
  });

  it("creates the run directory private to the user", () => {
    const workspace = seededWorkspace();
    // 0700 on the workspace and its parents: a run's transcript and artifacts are
    // readable by the operator, not by every process on the machine.
    expect(statSync(workspace.path).mode & 0o077).toBe(0);
  });
});
