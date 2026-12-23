import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  retryPolicySchema,
  type RetryPolicy,
  type Run,
} from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { EventBroker } from "../../src/events";
import { GraphRepository } from "../../src/graph/repository";
import type {
  RunProvider,
  RunProviderOutput,
} from "../../src/runtime/provider";
import { isGitWorktree } from "../../src/runtime/git-worktree";
import { RunQueueRepository } from "../../src/runtime/queue";
import { RunSupervisor } from "../../src/runtime/supervisor";
import { RunRepository, type CreateRunInput } from "../../src/runs/repository";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";
import * as ids from "../support/ids";

const NOW = "2026-12-14T00:00:00.000Z";
const BOARD_ID = "b_primary";
const LANE_ID = "c_coding";
const NODE_ID = "n_primary";
const PROFILE_ID = "profile_primary";
const OWNER = "engine_test";
const POLICY: RetryPolicy = retryPolicySchema.parse({
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
});

function git(args: readonly string[], cwd: string): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * A coding run: it edits the README it was given and writes one new file, which
 * is exactly what a diff summary exists to report.
 */
class CodingProvider implements RunProvider {
  readonly paths: string[] = [];

  async *execute(input: {
    run: Run;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterable<RunProviderOutput> {
    this.paths.push(input.workspacePath);
    writeFileSync(
      join(input.workspacePath, "feature.ts"),
      "export const x = 1;\n",
    );
    // A shared workspace is empty until the run writes into it, so the README is
    // appended when it exists and created when it does not.
    const readme = join(input.workspacePath, "README.md");
    const previous = existsSync(readme) ? readFileSync(readme, "utf8") : "";
    writeFileSync(readme, `${previous}one more line\n`);
    yield {
      type: "progress",
      payload: { step: 1, total: 1, message: "Edited." },
    };
    yield { type: "completion", payload: { summary: "Wrote feature.ts." } };
  }
}

let root: string;
let repoPath: string;
let workspaceRoot: string;
let handle: DatabaseHandle;
let runs: RunRepository;
let queue: RunQueueRepository;
let graph: GraphRepository;
let workflow: WorkflowMetadataRepository;
let broker: EventBroker;
const supervisors: RunSupervisor[] = [];

function insertBoard(): void {
  handle.sqlite
    .prepare(
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      PROFILE_ID,
      "hermes",
      "Primary",
      '[{"id":"model-a"}]',
      "{}",
      '{"allowed_tools":[],"denied_tools":[],"filesystem_scope":"workspace","network_access":false}',
      NOW,
      NOW,
    );
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run(BOARD_ID, "Primary", "Coding board", NOW, NOW);
}

function insertLane(policy: Record<string, unknown>): void {
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, 'stage', ?, '', ?, 0, ?, '{}', ?, ?)`,
    )
    .run(
      LANE_ID,
      BOARD_ID,
      "Coding",
      "coding",
      JSON.stringify({
        description: "Codes.",
        guide_markdown: "Codes.",
        color_token: null,
        icon: null,
        policy: { allowed_from: ["coding"], allowed_to: ["done"], ...policy },
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      }),
      NOW,
      NOW,
    );
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      NODE_ID,
      BOARD_ID,
      "A coding task",
      "Do the work.",
      "coding",
      LANE_ID,
      JSON.stringify(POLICY),
      NOW,
      NOW,
    );
}

function runInput(): CreateRunInput {
  return {
    node_id: ids.nodeId(NODE_ID),
    platform: "hermes",
    model: "model-a",
    executor_profile_id: PROFILE_ID,
    policy_version: 1,
    provider_session_id: null,
    role: "worker",
    status: "queued",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: null,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
  };
}

function createRun(): Run {
  const run = runs.createRun(runInput());
  const event = runs.appendEvent({
    board_id: ids.boardId(BOARD_ID),
    node_id: run.node_id,
    run_id: run.id,
    type: "run.queued",
    actor_type: "engine",
    actor_id: "engine",
    payload: {
      platform: run.platform,
      model: run.model,
      attempt: run.attempt,
      retry_policy: POLICY,
    },
  });
  broker.publish(event);
  return run;
}

function makeSupervisor(
  provider: RunProvider,
  overrides: { worktreeRepoPath?: string | null } = {},
): RunSupervisor {
  const supervisor = new RunSupervisor({
    database: handle,
    queue,
    runs,
    workflow,
    graph,
    eventBroker: broker,
    workspaceRoot,
    provider,
    owner: OWNER,
    clock: () => NOW,
    ...(overrides.worktreeRepoPath === undefined
      ? { worktreeRepoPath: repoPath }
      : { worktreeRepoPath: overrides.worktreeRepoPath }),
  });
  supervisors.push(supervisor);
  return supervisor;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Condition did not become true.");
}

async function runToSettlement(
  supervisor: RunSupervisor,
  run: Run,
): Promise<Run> {
  await supervisor.start();
  await waitFor(
    () =>
      runs.getRun(run.id)?.status === "completed" ||
      runs.getRun(run.id)?.status === "failed",
  );
  await supervisor.stop();
  return runs.getRun(run.id)!;
}

beforeEach(() => {
  root = realpathSync(
    mkdtempSync(join(tmpdir(), "work-graph-worktree-run-")),
  );
  repoPath = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repoPath], {
    stdio: "ignore",
  });
  git(["config", "user.email", "engine@work-graph.test"], repoPath);
  git(["config", "user.name", "Work Graph"], repoPath);
  writeFileSync(join(repoPath, "README.md"), "# Project\n");
  git(["add", "README.md"], repoPath);
  git(["commit", "-q", "-m", "initial"], repoPath);

  workspaceRoot = join(root, "workspaces");
  handle = openDatabase(join(root, "work-graph.sqlite"));
  insertBoard();
  runs = new RunRepository(handle);
  queue = new RunQueueRepository(handle, () => NOW);
  graph = new GraphRepository(handle);
  workflow = new WorkflowMetadataRepository(handle);
  broker = new EventBroker();
});

afterEach(async () => {
  await Promise.allSettled(supervisors.splice(0).map((item) => item.stop()));
  closeDatabase(handle);
  rmSync(root, { recursive: true, force: true });
});

describe("a lane with workspace_mode git_worktree", () => {
  it("runs the node in its own worktree and records the diff as an artifact", async () => {
    insertLane({ workspace_mode: "git_worktree" });
    const run = createRun();
    const provider = new CodingProvider();
    const settled = await runToSettlement(makeSupervisor(provider), run);

    expect(settled.status).toBe("completed");
    const workspace = workflow.getWorkspace(settled.workspace_id!)!;
    expect(workspace.path).toBe(
      join(workspaceRoot, BOARD_ID, NODE_ID, `run-${run.id}`),
    );
    // The provider ran inside a real linked worktree, on the node's branch.
    expect(isGitWorktree(workspace.path)).toBe(true);
    expect(provider.paths).toEqual([workspace.path]);
    expect(
      git(["rev-parse", "--abbrev-ref", "HEAD"], workspace.path).trim(),
    ).toBe("wg/n_primary");

    const artifacts = workflow.listArtifacts({ nodeId: NODE_ID });
    const summary = artifacts.find(
      (artifact) => artifact.name === "diff_summary.md",
    );
    expect(summary).toBeDefined();
    expect(summary).toMatchObject({
      run_id: run.id,
      media_type: "text/markdown",
      status: "available",
    });
    const text = readFileSync(summary!.path, "utf8");
    expect(text).toContain("feature.ts");
    expect(text).toContain("README.md");
    expect(text).toContain("files changed: 2");
  });

  it("reuses the node's worktree on a second run instead of refusing the branch", async () => {
    insertLane({ workspace_mode: "git_worktree" });
    const provider = new CodingProvider();
    const supervisor = makeSupervisor(provider);
    const first = await runToSettlement(supervisor, createRun());
    const second = await runToSettlement(supervisor, createRun());

    expect(first.status).toBe("completed");
    expect(second.status).toBe("completed");
    expect(second.workspace_id).toBe(first.workspace_id);
    expect(new Set(provider.paths).size).toBe(1);
    expect(isGitWorktree(provider.paths[0]!)).toBe(true);
  });

  it("fails the run, legibly, when no repository is configured", async () => {
    insertLane({ workspace_mode: "git_worktree" });
    const run = createRun();
    const settled = await runToSettlement(
      makeSupervisor(new CodingProvider(), { worktreeRepoPath: null }),
      run,
    );

    expect(settled.status).toBe("failed");
    expect(settled.error?.code).toBe("workspace_worktree_not_a_repository");
    expect(settled.error?.message).toContain("WORK_GRAPH_WORKTREE_REPO");
    // Nothing was created and no workspace row was written, so the refusal
    // cannot be mistaken for a run that executed somewhere else.
    expect(workflow.listWorkspaces(BOARD_ID)).toEqual([]);
  });

  it("refuses a dirty repository rather than branching from a moving base", async () => {
    insertLane({ workspace_mode: "git_worktree" });
    writeFileSync(join(repoPath, "half-done.txt"), "uncommitted\n");
    const run = createRun();
    const settled = await runToSettlement(
      makeSupervisor(new CodingProvider()),
      run,
    );

    expect(settled.status).toBe("failed");
    expect(settled.error?.code).toBe("workspace_worktree_dirty_repository");
    expect(workflow.listWorkspaces(BOARD_ID)).toEqual([]);
  });
});

describe("a lane that did not opt in", () => {
  it("keeps the shared workspace and captures no diff", async () => {
    insertLane({});
    const run = createRun();
    const settled = await runToSettlement(
      makeSupervisor(new CodingProvider()),
      run,
    );

    expect(settled.status).toBe("completed");
    const workspace = workflow.getWorkspace(settled.workspace_id!)!;
    expect(existsSync(workspace.path)).toBe(true);
    expect(isGitWorktree(workspace.path)).toBe(false);
    expect(workflow.listArtifacts({ nodeId: NODE_ID })).toEqual([]);
    // The repository is untouched by a lane that never asked for isolation.
    expect(git(["worktree", "list", "--porcelain"], repoPath)).not.toContain(
      "wg/",
    );
  });
});
