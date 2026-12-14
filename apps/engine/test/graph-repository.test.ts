import {
  BlockingCycleError,
  type ExecutorResolution,
  type ReviewerResolution,
} from "@work-graph/graph";
import {
  columnSchema,
  edgeSchema,
  providerProfileSchema,
  stageNodeSchema,
  workNodeSchema,
  type Column,
  type Edge,
  type ProviderProfile,
  type Run,
  type StageNode,
  type WorkNode,
} from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";
import { stageNodeFromColumn } from "../src/graph/board-templates";
import { GraphRepository } from "../src/graph/repository";
import type { BoardRecord } from "../src/types";
import * as ids from "./support/ids";

const T0 = "2026-11-29T00:00:00.000Z";
const T1 = "2026-11-29T01:00:00.000Z";

let database: DatabaseHandle | undefined;
let repository: GraphRepository;

beforeEach(() => {
  database = openDatabase(":memory:");
  repository = new GraphRepository(database);
});

afterEach(() => {
  if (database !== undefined) {
    closeDatabase(database);
    database = undefined;
  }
});

function handle(): DatabaseHandle {
  if (database === undefined) {
    throw new Error("test database is not open");
  }
  return database;
}

function makeBoard(overrides: Partial<BoardRecord> = {}): BoardRecord {
  return {
    id: ids.boardId("b_01"),
    name: "Board",
    goal: "Ship the graph core",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: T0,
    updated_at: T0,
    ...overrides,
  };
}

function makeProfile(
  id = "pp_executor",
  platform: ProviderProfile["platform"] = "hermes",
): ProviderProfile {
  return providerProfileSchema.parse({
    id,
    platform,
    name: id,
    config: {},
    models: [{ id: `${id}_worker` }, { id: `${id}_reviewer` }],
    role_defaults: {
      worker: `${id}_worker`,
      orchestrator: null,
      reviewer: `${id}_reviewer`,
    },
    capabilities: {},
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    created_at: T0,
    updated_at: T0,
  });
}

function makeColumn(
  boardId: string,
  order = 0,
  state = "todo",
  overrides: Partial<Column> = {},
): Column {
  return columnSchema.parse({
    id: `c_${boardId}_${state}_${order}`,
    board_id: boardId,
    name: state,
    description: `${state} work`,
    guide_markdown: `Guide for ${state}`,
    order,
    color_token: "blue",
    icon: "list-checks",
    workflow_state: state,
    policy: {},
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: {},
    policy_version: 1,
    ...overrides,
  });
}

/** A column is a projection of a stage node; tests seed stages, not columns. */
function createStage(column: Column): StageNode {
  return repository.createStageNode(
    stageNodeFromColumn(column, column.order, T0),
  );
}

function makeNode(
  boardId: string,
  columnId: string,
  id: string,
  overrides: Partial<WorkNode> = {},
): WorkNode {
  return workNodeSchema.parse({
    id,
    board_id: boardId,
    title: id,
    body: "",
    workflow_state: "todo",
    kind: "work",
    stage_node_id: columnId,
    retry_policy: {},
    priority: 1,
    created_at: T0,
    updated_at: T0,
    ...overrides,
  });
}

function makeStageNode(
  boardId: string,
  order = 0,
  overrides: Partial<StageNode> = {},
): StageNode {
  return stageNodeSchema.parse({
    id: `s_${boardId}_${order}`,
    board_id: boardId,
    kind: "stage",
    title: `Stage ${order}`,
    body: "",
    workflow_state: "todo",
    stage_node_id: null,
    order,
    stage: {
      description: `Stage ${order} description`,
      guide_markdown: `Stage ${order} guide`,
      color_token: "blue",
      icon: "list-checks",
      policy: {},
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      retry_policy: {},
      policy_version: 1,
    },
    metadata: {},
    created_at: T0,
    updated_at: T0,
    ...overrides,
  });
}

function makeWorkNode(
  boardId: string,
  stageNodeId: string | null,
  id: string,
  overrides: Partial<WorkNode> = {},
): WorkNode {
  return workNodeSchema.parse({
    id,
    board_id: boardId,
    kind: "work",
    title: id,
    body: "",
    workflow_state: "todo",
    stage_node_id: stageNodeId,
    retry_policy: {},
    priority: 1,
    created_at: T0,
    updated_at: T0,
    ...overrides,
  });
}

function makeEdge(
  boardId: string,
  sourceNodeId: string,
  targetNodeId: string,
  id: string,
  overrides: Partial<Edge> = {},
): Edge {
  return edgeSchema.parse({
    id,
    board_id: boardId,
    source_node_id: sourceNodeId,
    target_node_id: targetNodeId,
    type: "blocks",
    required: true,
    created_at: T0,
    ...overrides,
  });
}

function createBaseGraph() {
  const board = makeBoard();
  repository.createBoard(board);
  const column = makeColumn(board.id);
  createStage(column);

  return { board, column };
}

function insertRun(
  nodeId: string,
  profileId: string,
  workspaceId: string,
  options: {
    role?: Run["role"];
    status?: Run["status"];
    reviewedRunId?: number | null;
  } = {},
): number {
  const result = handle()
    .sqlite.prepare(
      `insert into runs (
        node_id, platform, model, executor_profile_id, policy_version, role,
        attempt, status, retryability, retry_actions_json, reviewed_run_id,
        workspace_id, started_at, ended_at, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nodeId,
      "hermes",
      `${profileId}_worker`,
      profileId,
      1,
      options.role ?? "worker",
      1,
      options.status ?? "running",
      "not_applicable",
      "[]",
      options.reviewedRunId ?? null,
      workspaceId,
      T0,
      options.status === "completed" ? T1 : null,
      T0,
      T0,
    );

  return Number(result.lastInsertRowid);
}

describe("GraphRepository boards", () => {
  it("creates, reads, and lists boards in deterministic order", () => {
    const first = makeBoard();
    const second = makeBoard({
      id: ids.boardId("b_02"),
      name: "Second",
      created_at: T1,
      updated_at: T1,
    });

    // A board record without a reviewer reads back with the column's null default.
    const stored = (board: typeof first) => ({
      ...board,
      default_reviewer_profile_id: null,
    });

    expect(repository.createBoard(second)).toEqual(stored(second));
    expect(repository.createBoard(first)).toEqual(stored(first));
    expect(repository.getBoard(first.id)).toEqual(stored(first));
    expect(repository.getBoard("missing")).toBeNull();
    expect(repository.listBoards()).toEqual([stored(first), stored(second)]);
  });

  it("rejects a board with a non-canonical timestamp before insert", () => {
    const board = makeBoard({ created_at: "not-a-timestamp" });

    expect(() => repository.createBoard(board)).toThrow(/created_at/);
    expect(repository.listBoards()).toEqual([]);
  });
});

describe("GraphRepository provider profiles", () => {
  it("round-trips provider profiles", () => {
    const profile = makeProfile();

    expect(repository.createProviderProfile(profile)).toEqual(profile);
    expect(repository.getProviderProfile(profile.id)).toEqual(profile);
    expect(repository.getProviderProfile("missing")).toBeNull();
    expect(repository.listProviderProfiles()).toEqual([profile]);
  });

  it("rejects a domain-invalid profile before writing", () => {
    const profile = makeProfile();
    const invalid: ProviderProfile = {
      ...profile,
      role_defaults: {
        ...profile.role_defaults,
        worker: "undeclared-model",
      },
    };

    expect(() => repository.createProviderProfile(invalid)).toThrow(
      /must reference a declared model/,
    );
    expect(repository.listProviderProfiles()).toEqual([]);
  });
});

describe("GraphRepository column projection", () => {
  it("round-trips every column contract field", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const column = makeColumn(board.id, 3, "review", {
      description: "Independent verification",
      color_token: "violet",
      icon: "shield-check",
      policy: {
        allowed_from: ["review"],
        allowed_to: ["done"],
        entry_criteria: [],
        exit_criteria: ["review_decision_recorded"],
        required_artifacts: ["diff_summary"],
        required_checks: ["unit"],
        satisfying_states: ["done"],
        approval_policy: "human_required",
        approval_condition: null,
        advance_on_complete: null,
        executor_override: { platform: "claude", model: null },
        wip_limit: 3,
        runtime_controlled: true,
        allow_decompose: false,
        allow_browser: null,
        allow_skills: null,
        allowed_skills: [],
        workspace_mode: "git_worktree",
      },
      retry_policy: {
        max_attempts: 1,
        auto_retry: false,
        prefer_checkpoint_resume: false,
        requires_human_approval: true,
        allowed_platforms: ["claude"],
        allowed_models: [],
        non_retriable_reasons: [],
      },
      policy_version: 4,
    });

    expect(repository.getStageColumn(column.id)).toBeNull();
    expect(createStage(column)).toMatchObject({
      id: column.id,
      kind: "stage",
      title: column.name,
      order: column.order,
    });
    expect(repository.getStageColumn(column.id)).toEqual(column);
    expect(repository.getStageColumn("missing")).toBeNull();
    expect(repository.listStageColumns(board.id)).toEqual([column]);

    const row = handle()
      .sqlite.prepare('select "order", stage_json from nodes where id = ?')
      .get(column.id) as { order: number; stage_json: string } | undefined;
    expect(row?.order).toBe(3);
    const stageJson = JSON.parse(row?.stage_json ?? "{}") as {
      guide_markdown: string;
      policy: Record<string, unknown>;
    };
    expect(stageJson.guide_markdown).toBe(column.guide_markdown);
    expect(stageJson.policy).toMatchObject({
      approval_policy: "human_required",
      runtime_controlled: true,
      allow_decompose: false,
      workspace_mode: "git_worktree",
    });
  });

  it("rejects a domain-invalid stage before writing", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const column = makeColumn(board.id);
    const invalid: Column = {
      ...column,
      policy: {
        ...column.policy,
        approval_policy: "conditional",
        approval_condition: null,
      },
    };

    expect(() => createStage(invalid)).toThrow(
      /approval_condition is required/,
    );
    expect(repository.listStageColumns(board.id)).toEqual([]);
  });
});

describe("GraphRepository nodes", () => {
  it("round-trips nodes and preserves created_at on update", () => {
    const { board, column } = createBaseGraph();
    const node = makeNode(board.id, column.id, "n_a");

    expect(repository.createWorkNode(node)).toEqual(node);
    expect(repository.getNode(node.id)).toEqual(node);
    expect(repository.getNode("missing")).toBeNull();
    expect(repository.listPlacedNodes(board.id)).toEqual([node]);

    const updated = repository.updateWorkNode({
      ...node,
      title: "Updated title",
      created_at: T1,
      updated_at: T1,
    });

    expect(updated.title).toBe("Updated title");
    expect(updated.created_at).toBe(T0);
    expect(updated.updated_at).toBe(T1);
    expect(repository.getNode(node.id)).toEqual(updated);
  });

  it("rejects another node's run on create before writing", () => {
    const { board, column } = createBaseGraph();
    const profile = makeProfile();
    repository.createProviderProfile(profile);
    const owner = makeNode(board.id, column.id, "n_run_owner");
    repository.createWorkNode(owner);
    const runId = insertRun(owner.id, profile.id, "w_owner");
    const node = makeNode(board.id, column.id, "n_create_target", {
      last_run_id: runId,
    });

    expect(() => repository.createWorkNode(node)).toThrow(
      `last_run_id ${runId} belongs to node ${owner.id}`,
    );
    expect(repository.getNode(node.id)).toBeNull();
  });

  it("requires an existing row before update", () => {
    const { board, column } = createBaseGraph();
    const node = makeNode(board.id, column.id, "n_missing");

    expect(() => repository.updateWorkNode(node)).toThrow(/does not exist/);
  });

  it("rejects another node's run on update before writing", () => {
    const { board, column } = createBaseGraph();
    const profile = makeProfile();
    repository.createProviderProfile(profile);
    const owner = makeNode(board.id, column.id, "n_run_owner");
    const node = makeNode(board.id, column.id, "n_update_target");
    repository.createWorkNode(owner);
    repository.createWorkNode(node);
    const runId = insertRun(owner.id, profile.id, "w_owner");

    expect(() =>
      repository.updateWorkNode(node.id, { last_run_id: runId }),
    ).toThrow(`last_run_id ${runId} belongs to node ${owner.id}`);
    expect(repository.getNode(node.id)).toEqual(node);
  });

  it("rejects a domain-invalid node before writing", () => {
    const { board, column } = createBaseGraph();
    const invalid: WorkNode = {
      ...makeNode(board.id, column.id, "n_invalid"),
      executor_platform: "hermes",
      executor_profile_id: null,
    };

    expect(() => repository.createWorkNode(invalid)).toThrow(
      /executor_profile_id is required/,
    );
    expect(repository.listPlacedNodes(board.id)).toEqual([]);
  });

  it("surfaces corrupt persisted JSON instead of returning a partial node", () => {
    const { board, column } = createBaseGraph();
    const node = makeNode(board.id, column.id, "n_corrupt");
    repository.createWorkNode(node);
    handle()
      .sqlite.prepare("update nodes set metadata_json = ? where id = ?")
      .run("{not-json", node.id);

    expect(() => repository.getNode(node.id)).toThrow(SyntaxError);
  });
});

describe("GraphRepository canonical stage nodes", () => {
  it("round-trips stage nodes in deterministic order", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const second = makeStageNode(board.id, 2, {
      id: "s_second",
      workflow_state: "done",
    });
    const first = makeStageNode(board.id, 1, { id: "s_first" });

    expect(repository.createStageNode(second)).toEqual(second);
    expect(repository.createStageNode(first)).toEqual(first);
    expect(repository.getStageNode(first.id)).toEqual(first);
    expect(repository.getStageNode("missing")).toBeNull();
    expect(repository.listStageNodes(board.id)).toEqual([first, second]);
  });

  it("projects a created stage as a column", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const stage = makeStageNode(board.id, 3, { id: "s_mirrored" });

    repository.createStageNode(stage);

    expect(repository.getStageColumn(stage.id)).toMatchObject({
      id: stage.id,
      name: stage.title,
      order: 3,
    });
  });

  it("rejects a stage board change without mutating the stage", () => {
    const board = makeBoard();
    const otherBoard = makeBoard({ id: ids.boardId("b_02") });
    repository.createBoard(board);
    repository.createBoard(otherBoard);
    const stage = makeStageNode(board.id);
    repository.createStageNode(stage);

    expect(() =>
      repository.updateStageNode(stage.id, { board_id: otherBoard.id }),
    ).toThrow(/cannot change/);
    expect(repository.getStageNode(stage.id)).toEqual(stage);
  });

  it("projects column reads from stage nodes", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const stage = makeStageNode(board.id, 4, {
      id: "s_ready",
      title: "Ready",
      workflow_state: "ready",
      stage: {
        ...makeStageNode(board.id).stage,
        description: "Ready for execution",
        guide_markdown: "Verify the change",
        color_token: "violet",
        icon: "shield-check",
        policy: {
          ...makeStageNode(board.id).stage.policy,
          allowed_to: ["done"],
          wip_limit: 3,
        },
        policy_version: 4,
      },
    });
    repository.createStageNode(stage);

    expect(repository.getStageColumn(stage.id)).toEqual(
      columnSchema.parse({
        id: stage.id,
        board_id: stage.board_id,
        name: stage.title,
        description: stage.stage.description,
        guide_markdown: stage.stage.guide_markdown,
        order: stage.order,
        color_token: stage.stage.color_token,
        icon: stage.stage.icon,
        workflow_state: stage.workflow_state,
        policy: stage.stage.policy,
        default_executor_profile_id: stage.stage.default_executor_profile_id,
        default_reviewer_profile_id: stage.stage.default_reviewer_profile_id,
        retry_policy: stage.stage.retry_policy,
        policy_version: stage.stage.policy_version,
      }),
    );
    expect(repository.listStageColumns(board.id)).toHaveLength(1);
  });

  it("updates stage configuration and its column projection", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const stage = makeStageNode(board.id);
    repository.createStageNode(stage);

    const updated = repository.updateStageNode(stage.id, {
      title: "Renamed stage",
      order: 7,
      stage: {
        ...stage.stage,
        description: "Updated description",
        policy_version: 2,
      },
    });

    expect(updated).toMatchObject({
      title: "Renamed stage",
      order: 7,
      stage: { description: "Updated description", policy_version: 2 },
    });
    expect(repository.getStageColumn(stage.id)).toMatchObject({
      name: "Renamed stage",
      description: "Updated description",
      order: 7,
      policy_version: 2,
    });
  });
});

describe("GraphRepository canonical work nodes", () => {
  it("persists canonical fields for a placed work node", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const stage = makeStageNode(board.id, 0, { id: "s_ready" });
    repository.createStageNode(stage);
    const node = makeWorkNode(board.id, stage.id, "n_ready", { order: 7 });

    expect(repository.createWorkNode(node)).toEqual(node);
    expect(repository.getNode(node.id)).toEqual(node);
    expect(repository.listWorkNodes(board.id)).toEqual([node]);
    expect(
      handle()
        .sqlite.prepare(
          'select kind, stage_node_id, "order", stage_json from nodes where id = ?',
        )
        .get(node.id),
    ).toEqual({
      kind: "work",
      stage_node_id: stage.id,
      order: 7,
      stage_json: null,
    });
  });

  it("round-trips an interstitial work node", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const node = makeWorkNode(board.id, null, "n_between", { order: 3 });

    expect(repository.createWorkNode(node)).toEqual(node);
    expect(repository.getNode(node.id)).toEqual(node);
    expect(repository.listWorkNodes(board.id)).toEqual([node]);
  });

  it("moves a work node by updating its stage and legacy alias", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const ready = makeColumn(board.id, 0, "ready", { id: "s_ready" });
    const done = makeColumn(board.id, 1, "done", { id: "s_done" });
    createStage(ready);
    createStage(done);
    const node = makeWorkNode(board.id, ready.id, "n_move");
    repository.createWorkNode(node);

    expect(repository.moveNode(node.id, done.id)).toMatchObject({
      stage_node_id: done.id,
    });
    expect(
      handle()
        .sqlite.prepare("select stage_node_id from nodes where id = ?")
        .get(node.id),
    ).toEqual({ stage_node_id: done.id });
  });

  it("rejects a missing stage reference before writing", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const node = makeWorkNode(board.id, "s_missing", "n_missing_stage");

    expect(() => repository.createWorkNode(node)).toThrow(/not found/);
    expect(repository.getNode(node.id)).toBeNull();
  });

  it("rejects a work node used as a stage reference", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const other = makeWorkNode(board.id, null, "n_other");
    repository.createWorkNode(other);
    const node = makeWorkNode(board.id, other.id, "n_bad_stage");

    expect(() => repository.createWorkNode(node)).toThrow(/not a stage/);
    expect(repository.getNode(node.id)).toBeNull();
  });

  it("rejects a stage reference from another board", () => {
    const board = makeBoard();
    const otherBoard = makeBoard({ id: ids.boardId("b_02") });
    repository.createBoard(board);
    repository.createBoard(otherBoard);
    const otherStage = makeStageNode(otherBoard.id, 0, { id: "s_other" });
    repository.createStageNode(otherStage);
    const node = makeWorkNode(board.id, otherStage.id, "n_cross_board");

    expect(() => repository.createWorkNode(node)).toThrow(/same board/);
    expect(repository.getNode(node.id)).toBeNull();
  });
});

describe("GraphRepository DTO adapters", () => {
  it("reads work that no stage holds yet as an interstitial node", () => {
    // A node with no stage is work the board owns and no lane holds. It is a node,
    // not a corrupt row: the old projection could only describe placed work, which
    // is why this row used to read as null.
    const board = makeBoard();
    repository.createBoard(board);
    handle()
      .sqlite.prepare(
        `insert into nodes (
          id, board_id, title, body, workflow_state, stage_node_id,
          retry_policy_json, created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("n_raw", board.id, "Raw", "", "todo", null, "{}", T0, T0);

    expect(repository.getNode("n_raw")).toMatchObject({
      id: "n_raw",
      stage_node_id: null,
      title: "Raw",
    });
    expect(
      repository.updateWorkNode("n_raw", { title: "Changed" }),
    ).toMatchObject({
      title: "Changed",
      // The merge must not invent or drop a placement.
      stage_node_id: null,
    });
  });

  it("keeps the fields a patch does not name", () => {
    // A patch is a partial work node, so the stage and the order survive unless the
    // caller names them — and when it names them, they move.
    const { board, column } = createBaseGraph();
    const done = makeStageNode(board.id, 1, { id: "s_keep_done" });
    repository.createStageNode(done);
    const node = makeWorkNode(board.id, column.id, "n_keep");
    repository.createWorkNode({ ...node, order: 7 });

    const renamed = repository.updateWorkNode("n_keep", { title: "Renamed" });
    expect(renamed).toMatchObject({
      title: "Renamed",
      order: 7,
      stage_node_id: column.id,
    });

    const moved = repository.updateWorkNode("n_keep", {
      stage_node_id: ids.stageId(done.id),
      order: 0,
    });
    expect(moved).toMatchObject({ stage_node_id: done.id, order: 0 });
  });

  it("leaves the row untouched when an interstitial update is refused", () => {
    const board = makeBoard();
    repository.createBoard(board);
    handle()
      .sqlite.prepare(
        `insert into nodes (
          id, board_id, title, body, workflow_state, stage_node_id,
          retry_policy_json, created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("n_raw", board.id, "Raw", "", "todo", null, "{}", T0, T0);

    // A stage on another board is a refused write, and the row it targeted must be
    // exactly as it was afterwards.
    const otherBoard = makeBoard({
      id: ids.boardId("b_02"),
      name: "Other board",
    });
    repository.createBoard(otherBoard);
    const foreign = makeStageNode(otherBoard.id, 0, { id: "s_foreign" });
    repository.createStageNode(foreign);

    expect(() =>
      repository.updateWorkNode("n_raw", {
        stage_node_id: ids.stageId(foreign.id),
      }),
    ).toThrow(/board/);
    expect(
      handle()
        .sqlite.prepare("select title, stage_node_id from nodes where id = ?")
        .get("n_raw"),
    ).toEqual({ title: "Raw", stage_node_id: null });
  });

  it("stores a stage as a node and writes no legacy column table", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const column = makeColumn(board.id, 2, "review");

    expect(createStage(column)).toMatchObject({
      id: column.id,
      kind: "stage",
    });
    expect(repository.getStageNode(column.id)).toMatchObject({
      kind: "stage",
      title: column.name,
      order: column.order,
      stage: { guide_markdown: column.guide_markdown },
    });
    expect(
      handle()
        .sqlite.prepare(
          "select name from sqlite_master where type = 'table' and name = 'columns'",
        )
        .get(),
    ).toBeUndefined();
  });

  it("rejects a duplicate stage id without replacing the existing node", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const column = makeColumn(board.id);
    createStage(column);
    const node = makeNode(board.id, column.id, "n_conflict");
    repository.createWorkNode(node);

    expect(() =>
      createStage(makeColumn(board.id, 1, "done", { id: node.id })),
    ).toThrow();
    expect(repository.getStageNode(node.id)).toBeNull();
    expect(repository.getNode(node.id)).toMatchObject({ id: node.id });
  });

  it("synchronizes canonical stage references through legacy node writes", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const ready = makeColumn(board.id, 0, "ready");
    const done = makeColumn(board.id, 1, "done");
    createStage(ready);
    createStage(done);
    const node = makeNode(board.id, ready.id, "n_legacy");
    repository.createWorkNode(node);

    expect(repository.getNode(node.id)).toMatchObject({
      stage_node_id: ready.id,
    });
    repository.updateWorkNode(node.id, { stage_node_id: ids.stageId(done.id) });
    expect(repository.getNode(node.id)).toMatchObject({
      stage_node_id: done.id,
    });
  });

  it("keeps stage nodes out of the legacy work-node list", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const stage = makeStageNode(board.id, 0, { id: "s_ready" });
    const placed = makeWorkNode(board.id, stage.id, "n_placed");
    const interstitial = makeWorkNode(board.id, null, "n_between");
    repository.createStageNode(stage);
    repository.createWorkNode(placed);
    repository.createWorkNode(interstitial);

    expect(repository.listPlacedNodes(board.id)).toEqual([
      makeNode(board.id, stage.id, placed.id),
    ]);
    expect(repository.listWorkNodes(board.id)).toEqual([interstitial, placed]);
  });
});

describe("GraphRepository edges", () => {
  it("rejects a blocking cycle transactionally with cycle evidence", () => {
    const { board, column } = createBaseGraph();
    const first = makeNode(board.id, column.id, "n_a");
    const second = makeNode(board.id, column.id, "n_b");
    repository.createWorkNode(first);
    repository.createWorkNode(second);

    const forward = makeEdge(board.id, first.id, second.id, "e_forward");
    repository.createEdge(forward);

    let error: unknown;
    try {
      repository.createEdge(
        makeEdge(board.id, second.id, first.id, "e_reverse"),
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(BlockingCycleError);
    expect((error as BlockingCycleError).cycles).toEqual([
      {
        node_ids: ["n_a", "n_b"],
        edge_ids: ["e_forward", "e_reverse"],
      },
    ]);
    expect(repository.listEdges(board.id)).toEqual([forward]);
    expect(repository.getEdge("e_reverse")).toBeNull();
  });

  it("allows a cycle made only of non-blocking edges", () => {
    const { board, column } = createBaseGraph();
    const first = makeNode(board.id, column.id, "n_a");
    const second = makeNode(board.id, column.id, "n_b");
    repository.createWorkNode(first);
    repository.createWorkNode(second);
    const forward = makeEdge(board.id, first.id, second.id, "e_forward", {
      type: "informs",
      required: false,
    });
    const reverse = makeEdge(board.id, second.id, first.id, "e_reverse", {
      type: "informs",
      required: false,
    });

    repository.createEdge(forward);
    expect(repository.createEdge(reverse)).toEqual(reverse);
    expect(repository.listEdges(board.id)).toEqual([forward, reverse]);
  });

  it("rejects self-loops and cross-board endpoints before writing", () => {
    const { board, column } = createBaseGraph();
    const node = makeNode(board.id, column.id, "n_a");
    repository.createWorkNode(node);
    const selfLoop: Edge = {
      ...makeEdge(board.id, node.id, "n_target", "e_self"),
      target_node_id: node.id,
    };

    expect(() => repository.createEdge(selfLoop)).toThrow(
      /cannot connect a node to itself/,
    );
    expect(repository.listEdges(board.id)).toEqual([]);

    const otherBoard = makeBoard({ id: ids.boardId("b_02") });
    repository.createBoard(otherBoard);
    const otherColumn = makeColumn(otherBoard.id);
    createStage(otherColumn);
    const otherNode = makeNode(otherBoard.id, otherColumn.id, "n_other");
    repository.createWorkNode(otherNode);

    expect(() =>
      repository.createEdge(
        makeEdge(board.id, node.id, otherNode.id, "e_cross_board"),
      ),
    ).toThrow(/same board/);
    expect(repository.listEdges(board.id)).toEqual([]);
  });

  it("rejects a stage node as an edge endpoint", () => {
    const { board, column } = createBaseGraph();
    const node = makeNode(board.id, column.id, "n_edge");
    repository.createWorkNode(node);

    expect(() =>
      repository.createEdge(
        makeEdge(board.id, column.id, node.id, "e_stage_endpoint"),
      ),
    ).toThrow(/work nodes/);
    expect(repository.listEdges(board.id)).toEqual([]);
  });

  it("accepts an interstitial work node as an edge endpoint", () => {
    const { board, column } = createBaseGraph();
    const placed = makeNode(board.id, column.id, "n_placed");
    const interstitial = makeWorkNode(board.id, null, "n_between");
    repository.createWorkNode(placed);
    repository.createWorkNode(interstitial);
    const edge = makeEdge(
      board.id,
      interstitial.id,
      placed.id,
      "e_interstitial_endpoint",
    );

    expect(repository.createEdge(edge)).toMatchObject({
      id: edge.id,
      source_node_id: interstitial.id,
      target_node_id: placed.id,
    });
    expect(repository.listEdges(board.id)).toHaveLength(1);
  });

  it("deletes an edge and reports whether a row changed", () => {
    const { board, column } = createBaseGraph();
    const first = makeNode(board.id, column.id, "n_a");
    const second = makeNode(board.id, column.id, "n_b");
    repository.createWorkNode(first);
    repository.createWorkNode(second);
    const edge = makeEdge(board.id, first.id, second.id, "e_01");
    repository.createEdge(edge);

    expect(repository.deleteEdge(edge.id)).toBe(true);
    expect(repository.getEdge(edge.id)).toBeNull();
    expect(repository.deleteEdge(edge.id)).toBe(false);
  });
});

describe("GraphRepository graph snapshots", () => {
  it("loads board-scoped graph facts and maps persisted rows", () => {
    const board = makeBoard();
    repository.createBoard(board);
    const executorProfile = makeProfile("pp_executor", "hermes");
    const reviewerProfile = makeProfile("pp_reviewer", "claude");
    repository.createProviderProfile(executorProfile);
    repository.createProviderProfile(reviewerProfile);

    const todo = makeColumn(board.id, 0, "todo");
    const review = makeColumn(board.id, 1, "review");
    createStage(review);
    createStage(todo);

    const first = makeNode(board.id, todo.id, "n_a");
    const second = makeNode(board.id, todo.id, "n_b");
    repository.createWorkNode(second);
    repository.createWorkNode(first);
    const edge = makeEdge(board.id, first.id, second.id, "e_01");
    repository.createEdge(edge);

    const otherBoard = makeBoard({ id: ids.boardId("b_02") });
    repository.createBoard(otherBoard);
    const otherColumn = makeColumn(otherBoard.id);
    createStage(otherColumn);
    repository.createWorkNode(
      makeNode(otherBoard.id, otherColumn.id, "n_other_board"),
    );

    for (const [id, nodeId, status] of [
      ["w_a", first.id, "active"],
      ["w_b", second.id, "paused"],
      ["w_other", "n_other_board", "active"],
    ] as const) {
      handle()
        .sqlite.prepare(
          `insert into workspaces (
            id, board_id, node_id, path, status, created_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          id === "w_other" ? otherBoard.id : board.id,
          nodeId,
          `/tmp/${id}`,
          status,
          T0,
          T0,
        );
    }

    const runId = insertRun(first.id, executorProfile.id, "w_a");
    handle()
      .sqlite.prepare(
        `insert into interactions (
          id, board_id, node_id, run_id, type, status, request_json, created_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "i_01",
        board.id,
        first.id,
        runId,
        "question",
        "waiting",
        JSON.stringify({
          title: "Choose",
          prompt: "Pick one",
          options: ["a", "b"],
          context: {},
        }),
        T0,
      );

    for (const [id, run, status] of [
      ["art_available", runId, "available"],
      ["art_unavailable", runId, "unavailable"],
      ["art_without_run", null, "available"],
    ] as const) {
      handle()
        .sqlite.prepare(
          `insert into artifacts (
            id, board_id, node_id, run_id, name, path, media_type,
            size_bytes, status, created_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          board.id,
          first.id,
          run,
          id,
          `/tmp/${id}`,
          "text/plain",
          0,
          status,
          T0,
        );
    }

    const executorResolutions = new Map<string, ExecutorResolution | null>([
      [
        first.id,
        {
          platform: "hermes",
          profile_id: executorProfile.id,
          model: "pp_executor_worker",
          available: true,
        },
      ],
      [second.id, null],
    ]);
    const reviewerResolutions = new Map<string, ReviewerResolution | null>([
      [
        second.id,
        {
          profile_id: reviewerProfile.id,
          available: true,
          separate: true,
        },
      ],
    ]);

    const snapshot = repository.loadGraphSnapshot(board.id, {
      executorResolutions,
      reviewerResolutions,
      canCreateWorkspace: true,
    });

    expect(snapshot.nodes).toEqual([first, second]);
    expect(snapshot.columns).toEqual([todo, review]);
    expect(snapshot.edges).toEqual([edge]);
    expect(snapshot.runs.map((run) => run.id)).toEqual([runId]);
    expect(snapshot.interactions.map((interaction) => interaction.id)).toEqual([
      "i_01",
    ]);
    expect(snapshot.artifacts).toEqual([
      {
        id: "art_available",
        node_id: first.id,
        run_id: runId,
        available: true,
      },
      {
        id: "art_unavailable",
        node_id: first.id,
        run_id: runId,
        available: false,
      },
    ]);
    expect(snapshot.workspaces).toEqual([
      { id: "w_a", node_id: first.id, available: true },
      { id: "w_b", node_id: second.id, available: false },
    ]);
    expect(snapshot.executor_resolutions.get(first.id)).toEqual(
      executorResolutions.get(first.id),
    );
    expect(snapshot.executor_resolutions.get(second.id)).toBeNull();
    expect(snapshot.reviewer_resolutions.get(second.id)).toEqual(
      reviewerResolutions.get(second.id),
    );
    expect(snapshot.can_create_workspace).toBe(true);
  });

  it("excludes global resolutions for nodes outside the requested board", () => {
    const { board, column } = createBaseGraph();
    const node = makeNode(board.id, column.id, "n_in_board");
    repository.createWorkNode(node);
    const otherBoard = makeBoard({ id: ids.boardId("b_02") });
    repository.createBoard(otherBoard);
    const otherColumn = makeColumn(otherBoard.id);
    createStage(otherColumn);
    const otherNode = makeNode(otherBoard.id, otherColumn.id, "n_other_board");
    repository.createWorkNode(otherNode);
    const globalExecutorResolutions = new Map<
      string,
      ExecutorResolution | null
    >([
      [node.id, null],
      [otherNode.id, null],
    ]);
    const globalReviewerResolutions = new Map<
      string,
      ReviewerResolution | null
    >([
      [node.id, null],
      [otherNode.id, null],
    ]);

    const snapshot = repository.loadGraphSnapshot(board.id, {
      executorResolutions: globalExecutorResolutions,
      reviewerResolutions: globalReviewerResolutions,
    });

    expect(snapshot.executor_resolutions).toEqual(new Map([[node.id, null]]));
    expect(snapshot.executor_resolutions.has(otherNode.id)).toBe(false);
    expect(snapshot.reviewer_resolutions).toEqual(new Map([[node.id, null]]));
    expect(snapshot.reviewer_resolutions.has(otherNode.id)).toBe(false);
  });

  it("uses empty defaults when snapshot options are omitted", () => {
    const board = makeBoard();
    repository.createBoard(board);

    const snapshot = repository.loadGraphSnapshot(board.id);

    expect(snapshot).toEqual({
      nodes: [],
      work_nodes: [],
      columns: [],
      edges: [],
      runs: [],
      interactions: [],
      artifacts: [],
      workspaces: [],
      executor_resolutions: new Map(),
      reviewer_resolutions: new Map(),
      can_create_workspace: false,
    });
  });
});
