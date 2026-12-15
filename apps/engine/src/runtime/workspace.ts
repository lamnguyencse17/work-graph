import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { WorkspaceRecord } from "../types";
import { createNodeWorktree } from "./git-worktree";

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

export interface RunWorkspaceStore {
  createWorkspace(workspace: WorkspaceRecord): WorkspaceRecord;
}

export interface CreateRunWorkspaceInput {
  readonly workspaceRoot: string;
  readonly boardId: string;
  readonly nodeId: string;
  readonly runId: number;
  readonly now: string;
  readonly store: RunWorkspaceStore;
}

function safeSegment(value: string, field: string): string {
  if (!SAFE_SEGMENT.test(value)) {
    throw new Error(`${field} must be a safe path segment`);
  }
  return value;
}

function contained(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function ensureDirectory(root: string, segments: readonly string[]): string {
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error("Workspace path contains a non-directory or symlink");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      mkdirSync(current, { mode: 0o700 });
    }
  }
  return current;
}

export function validateRunWorkspace(input: {
  workspaceRoot: string;
  boardId: string;
  nodeId: string;
  path: string;
}): void {
  const boardId = safeSegment(input.boardId, "boardId");
  const nodeId = safeSegment(input.nodeId, "nodeId");
  const root = realpathSync(input.workspaceRoot);
  const parent = ensureDirectory(root, [boardId, nodeId]);
  const path = realpathSync(input.path);
  if (!contained(root, path) || !contained(parent, path)) {
    throw new Error("Workspace path escapes the configured root");
  }
  const stat = lstatSync(input.path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("Workspace path contains a non-directory or symlink");
  }
}

export function createRunWorkspace(
  input: CreateRunWorkspaceInput,
): WorkspaceRecord {
  const boardId = safeSegment(input.boardId, "boardId");
  const nodeId = safeSegment(input.nodeId, "nodeId");
  if (!Number.isSafeInteger(input.runId) || input.runId <= 0) {
    throw new Error("runId must be a positive integer");
  }

  mkdirSync(input.workspaceRoot, { recursive: true, mode: 0o700 });
  const root = realpathSync(input.workspaceRoot);
  const path = ensureDirectory(root, [boardId, nodeId, `run-${input.runId}`]);
  if (!contained(root, realpathSync(path))) {
    throw new Error("Workspace path escapes the configured root");
  }

  return input.store.createWorkspace({
    id: `w_${input.runId}`,
    board_id: boardId,
    node_id: nodeId,
    path,
    status: "active",
    created_at: input.now,
    updated_at: input.now,
  });
}

export interface CreateWorktreeWorkspaceInput extends CreateRunWorkspaceInput {
  /** The repository the node's branch is cut from. */
  readonly repoPath: string;
}

/**
 * A workspace that is its own checkout, on `wg/<node-id>`.
 *
 * The layout is the same one `createRunWorkspace` uses — `<root>/<board>/<node>/
 * run-<id>` — so every later reader (containment checks, artifact scan, the
 * provider's cwd) is unchanged. Only the last directory is created by git rather
 * than by `mkdir`, which is why the parent chain is made here and the leaf is
 * left to the worktree.
 */
export function createWorktreeWorkspace(
  input: CreateWorktreeWorkspaceInput,
): WorkspaceRecord {
  const boardId = safeSegment(input.boardId, "boardId");
  const nodeId = safeSegment(input.nodeId, "nodeId");
  if (!Number.isSafeInteger(input.runId) || input.runId <= 0) {
    throw new Error("runId must be a positive integer");
  }
  if (input.repoPath.trim() === "") {
    throw new Error("repoPath must name the repository to branch from");
  }

  mkdirSync(input.workspaceRoot, { recursive: true, mode: 0o700 });
  const root = realpathSync(input.workspaceRoot);
  const nodeDir = ensureDirectory(root, [boardId, nodeId]);
  const path = join(nodeDir, `run-${input.runId}`);
  if (!contained(root, join(nodeDir, `run-${input.runId}`))) {
    throw new Error("Workspace path escapes the configured root");
  }
  createNodeWorktree({
    repoPath: input.repoPath,
    worktreePath: path,
    nodeId,
  });
  validateRunWorkspace({
    workspaceRoot: root,
    boardId,
    nodeId,
    path,
  });

  return input.store.createWorkspace({
    id: `w_${input.runId}`,
    board_id: boardId,
    node_id: nodeId,
    path,
    status: "active",
    created_at: input.now,
    updated_at: input.now,
  });
}
