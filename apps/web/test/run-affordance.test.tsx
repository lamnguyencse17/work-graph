// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RetryPolicy,
  Run,
  StageNode,
  WorkNode,
} from "@work-graph/contracts";
import type {
  BoardGraph,
  BoardSummary,
  ProviderProfileSummary,
} from "../src/lib/types";
import type { ExecutorResolution } from "../src/lib/api";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({
  startRun: vi.fn(),
  updateNode: vi.fn(),
  retryRun: vi.fn(),
  selectNode: vi.fn(),
  executorResolution: vi.fn(),
}));

let boardValue: {
  graph: BoardGraph;
  profiles: ProviderProfileSummary[];
  startRun: typeof mocks.startRun;
  updateNode: typeof mocks.updateNode;
  retryRun: typeof mocks.retryRun;
  selectNode: typeof mocks.selectNode;
  selectedNodeId: string | null;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

// The panel asks the engine whether this node can run; every case supplies
// the verdict the engine would send instead of the client deriving its own.
vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof apiModule>();
  return {
    ...actual,
    api: { ...actual.api, executorResolution: mocks.executorResolution },
  };
});

import { ApiError } from "../src/lib/api";
import { NodeWorkPanel } from "../src/components/node-work-panel";
import { NodeCard } from "../src/components/node-card";
import type * as apiModule from "../src/lib/api";

const retryPolicy: RetryPolicy = {
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
};

const board: BoardSummary = {
  id: ids.boardId("b_1"),
  name: "Release board",
  goal: "Ship it.",
  default_executor_profile_id: null,
  default_reviewer_profile_id: null,
  allow_decompose: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

function stage(
  defaultExecutorProfileId: string | null,
  executorOverride: {
    platform: "hermes" | "claude";
    model: string | null;
  } | null = null,
): StageNode {
  return {
    id: "s_1",
    board_id: "b_1",
    kind: "stage",
    title: "Running",
    body: "",
    workflow_state: "running",
    stage_node_id: null,
    parent_node_id: null,
    order: 1,
    stage: {
      description: "",
      guide_markdown: "Do the work.",
      color_token: null,
      icon: null,
      policy: {
        allowed_from: [],
        allowed_to: [],
        entry_criteria: [],
        exit_criteria: [],
        required_artifacts: [],
        required_checks: [],
        satisfying_states: [],
        approval_policy: "none",
        approval_condition: null,
        executor_override: executorOverride,
        wip_limit: null,
        runtime_controlled: false,
        advance_on_complete: null,
        allow_decompose: null,
        allow_browser: null,
        allow_skills: null,
        allowed_skills: [],
        workspace_mode: "shared",
      },
      default_executor_profile_id: defaultExecutorProfileId,
      default_reviewer_profile_id: null,
      retry_policy: retryPolicy,
      policy_version: 1,
    },
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

const work: WorkNode = {
  id: ids.nodeId("n_1"),
  board_id: ids.boardId("b_1"),
  kind: "work",
  title: "Review change",
  body: "Verify the change.",
  workflow_state: "running",
  stage_node_id: ids.stageId("s_1"),
  parent_node_id: null,
  order: 0,
  executor_platform: null,
  executor_profile_id: null,
  model_override: null,
  reviewer_profile_id: null,
  review_required: false,
  allow_decompose_override: null,
  retry_policy: retryPolicy,
  workspace_id: null,
  priority: 0,
  acceptance_criteria: [],
  result: null,
  metadata: {},
  external_ref: null,
  policy_version: null,
  last_run_id: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  completed_at: null,
};

const profile: ProviderProfileSummary = {
  id: "pp_hermes",
  platform: "hermes",
  name: "Local Hermes",
  models: [{ id: "gpt-5.4-mini", effort: null, provider: null }],
  capabilities: {},
  role_defaults: {
    worker: "gpt-5.4-mini",
    orchestrator: null,
    reviewer: null,
  },
  role_efforts: { worker: null, orchestrator: null, reviewer: null },
  effort: null,
  tool_permissions: {
    allowed_tools: [],
    denied_tools: [],
    filesystem_scope: "workspace",
    network_access: false,
  },
};

const notReady: ExecutorResolution = {
  ok: false,
  platform: null,
  profile_id: null,
  model: null,
  issues: [
    {
      code: "executor_profile_missing",
      level: "node",
      reason: "no executor profile",
      message: "No executor profile is assigned by the node.",
    },
    {
      code: "executor_profile_missing",
      level: "stage",
      reason: "no executor profile",
      message: "No executor profile is assigned by the stage.",
    },
    {
      code: "executor_profile_missing",
      level: "board",
      reason: "no executor profile",
      message: "No executor profile is assigned by the board.",
    },
  ],
};

function graph(
  boardValue: BoardSummary,
  stageNode: StageNode,
  runs: Run[] = [],
): BoardGraph {
  return {
    board: boardValue,
    columns: [],
    stage_nodes: [stageNode],
    work_nodes: [work],
    nodes: [],
    edges: [],
    runs,
    interactions: [],
    readiness: [],
    latest_event_id: 0,
    readiness_summary: { total: 0, ready: 0, blocked: 0 },
  } as BoardGraph;
}

function setBoard(options: {
  defaultProfileId?: string | null;
  stageProfileId?: string | null;
  stageOverride?: {
    platform: "hermes" | "claude";
    model: string | null;
  } | null;
  profiles?: ProviderProfileSummary[];
  runs?: Run[];
}) {
  const stageNode = stage(
    options.stageProfileId ?? null,
    options.stageOverride ?? null,
  );
  boardValue = {
    graph: graph(
      {
        ...board,
        default_executor_profile_id: options.defaultProfileId ?? null,
      },
      stageNode,
      options.runs ?? [],
    ),
    profiles: options.profiles ?? [],
    startRun: mocks.startRun,
    updateNode: mocks.updateNode,
    retryRun: mocks.retryRun,
    selectNode: mocks.selectNode,
    selectedNodeId: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  setBoard({});
  mocks.executorResolution.mockResolvedValue({ resolution: notReady });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("a task's Run affordance", () => {
  it("stays disabled and says it is checking while the engine answers", () => {
    mocks.executorResolution.mockReturnValue(new Promise(() => {}));
    render(<NodeWorkPanel node={work} />);

    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    expect(
      screen.getByText("Checking whether this task can run…"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/No executor resolves for this task/),
    ).not.toBeInTheDocument();
  });

  it("disables Run and names every empty level the engine reports", async () => {
    setBoard({ profiles: [profile] });
    render(<NodeWorkPanel node={work} />);

    expect(
      await screen.findByText(/this task names no executor profile/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/the stage names no executor profile/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/the board names no default executor profile/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Add a provider profile in Settings/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  });

  it("enables Run with the engine's executor and shows the queued run", async () => {
    mocks.executorResolution.mockResolvedValue({
      resolution: {
        ok: true,
        platform: "hermes",
        profile_id: profile.id,
        model: "gpt-5.4-mini",
        issues: [],
      },
    });
    setBoard({ profiles: [profile], defaultProfileId: profile.id });
    mocks.startRun.mockResolvedValue({ id: 42, status: "queued" });
    render(<NodeWorkPanel node={work} />);

    const run = screen.getByRole("button", { name: "Run" });
    await waitFor(() => expect(run).toBeEnabled());
    expect(
      screen.getByText("Executor: Local Hermes · gpt-5.4-mini"),
    ).toBeInTheDocument();

    fireEvent.click(run);

    await waitFor(() => expect(mocks.startRun).toHaveBeenCalledWith("n_1"));
    expect(await screen.findByText("Run #42 · queued")).toBeInTheDocument();
  });

  it("holds Run while the task already has a live run", async () => {
    mocks.executorResolution.mockResolvedValue({
      resolution: {
        ok: true,
        platform: "hermes",
        profile_id: profile.id,
        model: "gpt-5.4-mini",
        issues: [],
      },
    });
    setBoard({
      profiles: [profile],
      defaultProfileId: profile.id,
      runs: [
        {
          id: 8,
          node_id: "n_1",
          role: "worker",
          status: "running",
        } as unknown as Run,
      ],
    });
    render(<NodeWorkPanel node={work} />);

    // One run owns the task while it is going: a second start is refused by the
    // engine, so the button says so instead of offering it.
    const run = screen.getByRole("button", { name: "Running…" });
    expect(run).toBeDisabled();
    expect(run).toHaveAttribute("title", "Run #8 is still going");
  });

  it("renders the engine's verdict for a stage-level executor override", async () => {
    // The client copy ignored column.policy.executor_override; the engine
    // resolves it, so the panel must show the engine's answer here.
    setBoard({
      profiles: [profile],
      defaultProfileId: profile.id,
      stageOverride: { platform: "claude", model: "sonnet-5" },
    });
    mocks.executorResolution.mockResolvedValue({
      resolution: {
        ok: true,
        platform: "claude",
        profile_id: profile.id,
        model: "sonnet-5",
        issues: [],
      },
    });
    render(<NodeWorkPanel node={work} />);

    await waitFor(() =>
      expect(mocks.executorResolution).toHaveBeenCalledWith("n_1"),
    );
    const run = screen.getByRole("button", { name: "Run" });
    await waitFor(() => expect(run).toBeEnabled());
    expect(
      screen.getByText("Executor: Local Hermes · sonnet-5"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/No executor resolves for this task/),
    ).not.toBeInTheDocument();
  });

  it("shows the engine's refusal and issues when the engine rejects the start", async () => {
    mocks.executorResolution.mockResolvedValue({
      resolution: {
        ok: true,
        platform: "hermes",
        profile_id: profile.id,
        model: "gpt-5.4-mini",
        issues: [],
      },
    });
    setBoard({
      profiles: [profile],
      stageProfileId: profile.id,
    });
    mocks.startRun.mockRejectedValue(
      new ApiError(
        409,
        "EXECUTOR_UNAVAILABLE",
        "No executor resolves for this node.",
        {
          issues: [{ level: "stage", reason: "no executor profile" }],
        },
      ),
    );
    render(<NodeWorkPanel node={work} />);

    const run = screen.getByRole("button", { name: "Run" });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No executor resolves for this node.");
    expect(alert).toHaveTextContent("stage: no executor profile");
  });
});

describe("the board projection of a started run", () => {
  it("shows the queued state on the task card", () => {
    render(
      <NodeCard
        node={work}
        run={{ id: 42, node_id: "n_1", status: "queued" } as Run}
        selected={false}
        onSelect={vi.fn()}
      />,
    );

    // The wire value is `queued`; a person reads "Queued". Both the label and the
    // absence of the raw token are asserted, because printing the enum would satisfy
    // a case that only looked for text.
    expect(screen.getByText("Queued")).toBeInTheDocument();
    expect(screen.queryByText("queued")).not.toBeInTheDocument();
  });

  it("names the reviewer that resolves even when the card's own flag is off", () => {
    // The card said "no review gate" while a reviewer ran, because the flag is not
    // what plans the review: the board default does. The card names the fact.
    render(
      <NodeCard
        node={{ ...work, review_required: false }}
        run={null}
        selected={false}
        onSelect={vi.fn()}
        reviewerName="Claude reviewer"
      />,
    );

    expect(screen.getByText("reviewed by Claude reviewer")).toBeInTheDocument();
    expect(screen.queryByText("no review gate")).not.toBeInTheDocument();
  });

  it("says which lane a finished run could not enter without a person", () => {
    // The engine stops at a lane that asks a person; the card must not read as
    // stuck, so it names the lane that is waiting for the move.
    render(
      <NodeCard
        node={{
          ...work,
          metadata: {
            advance_pending: {
              run_id: 42,
              from_stage: "s_1",
              to_state: "review",
              to_stage: "s_decision",
              to_title: "Decision",
              reason: "approval_required",
            },
          },
        }}
        run={{ id: 42, node_id: "n_1", status: "completed" } as Run}
        selected={false}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByText("ready for Decision")).toBeInTheDocument();
  });

  it("drops that note once the card is no longer in the lane it was written for", () => {
    render(
      <NodeCard
        node={{
          ...work,
          stage_node_id: ids.stageId("s_decision"),
          metadata: {
            advance_pending: {
              run_id: 42,
              from_stage: "s_1",
              to_state: "review",
              to_stage: "s_decision",
              to_title: "Decision",
            },
          },
        }}
        run={{ id: 42, node_id: "n_1", status: "completed" } as Run}
        selected={false}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.queryByText("ready for Decision")).not.toBeInTheDocument();
  });

  it("says nothing about a reviewer when none resolves and none is required", () => {
    // "no reviewer assigned" is the absence of a decision printed on every idle
    // card; a card that has nothing to say about review keeps quiet instead.
    render(
      <NodeCard
        node={{ ...work, review_required: false }}
        run={null}
        selected={false}
        onSelect={vi.fn()}
        reviewerName={null}
      />,
    );

    expect(screen.queryByText(/no reviewer assigned/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/reviewer required/i)).not.toBeInTheDocument();
  });
});
