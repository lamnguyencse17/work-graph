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
  Edge,
  RetryPolicy,
  Run,
  StageNode,
  WorkNode,
} from "@work-graph/contracts";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({
  updateStage: vi.fn(),
  updateNode: vi.fn(),
  selectNode: vi.fn(),
  retryRun: vi.fn(),
}));

let boardValue: {
  boardId: string | null;
  profiles: { id: string; name: string; platform: string; models: string[] }[];
  graph: {
    edges: Edge[];
    work_nodes: WorkNode[];
    stage_nodes: StageNode[];
    columns: [];
    runs: Run[];
    interactions: [];
  };
  subscribe: (listener: (event: unknown) => void) => () => void;
  updateStage: typeof mocks.updateStage;
  updateNode: typeof mocks.updateNode;
  selectNode: typeof mocks.selectNode;
  retryRun: typeof mocks.retryRun;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

// The thread tab reads the engine on mount; this file is about the surface those
// tabs sit in, so the read answers with an empty thread.
vi.mock("../src/lib/api", () => ({
  api: {
    nodeComments: async () => ({ comments: [] }),
    postComment: async () => ({ comment: null }),
    nodeQuestions: async () => ({ questions: [] }),
    askQuestion: async () => ({ question: null }),
    nodeOutput: async () => ({
      node_id: "n_1",
      stage: null,
      runs: [],
      artifacts: [
        {
          id: "artifact_1",
          run_id: 3,
          name: "REVIEW.txt",
          path: "/ws/artifacts/REVIEW.txt",
          media_type: "text/plain",
          size_bytes: 20,
          status: "available",
          versions: [],
        },
      ],
    }),
    artifactContent: async () => ({
      id: "artifact_1",
      name: "REVIEW.txt",
      media_type: "text/plain",
      size_bytes: 20,
      text: "Decision: changes requested.",
      truncated: false,
    }),
    artifactVersionContent: async () => ({
      id: "artifactv_1",
      name: "REVIEW.txt",
      media_type: "text/plain",
      size_bytes: 20,
      text: "Decision: changes requested.",
      truncated: false,
    }),
  },
  ApiError: class ApiError extends Error {},
}));

import { NodeWorkspace } from "../src/components/node-workspace";

const retryPolicy: RetryPolicy = {
  max_attempts: 3,
  auto_retry: true,
  prefer_checkpoint_resume: true,
  requires_human_approval: true,
  allowed_platforms: ["claude"],
  allowed_models: ["model-a"],
  non_retriable_reasons: ["permission_denied"],
};

const stage: StageNode = {
  id: "s_1",
  board_id: "b_1",
  kind: "stage",
  title: "Review",
  body: "Review changes.",
  workflow_state: "review",
  stage_node_id: null,
  parent_node_id: null,
  order: 1,
  stage: {
    description: "Review changes.",
    guide_markdown: "Review carefully.",
    color_token: null,
    icon: null,
    policy: {
      allowed_from: ["todo"],
      allowed_to: ["done"],
      entry_criteria: ["Ready"],
      exit_criteria: ["Approved"],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: [],
      approval_policy: "none",
      approval_condition: null,
      executor_override: null,
      wip_limit: 2,
      runtime_controlled: false,
      advance_on_complete: null,
      allow_decompose: null,
      allow_browser: null,
      allow_skills: null,
      allowed_skills: [],
      workspace_mode: "shared",
    },
    default_executor_profile_id: "p_1",
    default_reviewer_profile_id: "p_2",
    retry_policy: retryPolicy,
    policy_version: 1,
  },
  metadata: {},
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const work: WorkNode = {
  id: ids.nodeId("n_1"),
  board_id: ids.boardId("b_1"),
  kind: "work",
  title: "Review change",
  body: "Verify the change.",
  workflow_state: "review",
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

function edge(overrides: Partial<Edge> = {}): Edge {
  return {
    id: "e_1",
    board_id: "b_1",
    source_node_id: "n_1",
    target_node_id: "n_2",
    type: "blocks",
    required: true,
    label: null,
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as Edge;
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 7,
    node_id: "n_1",
    platform: "hermes",
    model: "model-h",
    executor_profile_id: "p_h",
    policy_version: 1,
    role: "executor",
    status: "running",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    lease_expires_at: null,
    ended_at: null,
    usage: {},
    created_at: "2026-11-30T11:00:00.000Z",
    ...overrides,
  } as Run;
}

const downstream: WorkNode = {
  ...work,
  id: ids.nodeId("n_2"),
  title: "Ship release",
};

const upstream: WorkNode = {
  ...work,
  id: ids.nodeId("n_3"),
  title: "Draft spec",
};

beforeEach(() => {
  vi.resetAllMocks();
  boardValue = {
    subscribe: () => () => undefined,
    boardId: null,
    profiles: [
      {
        id: "p_1",
        name: "Executor One",
        platform: "claude",
        models: ["model-a"],
      },
      {
        id: "p_2",
        name: "Reviewer Two",
        platform: "claude",
        models: ["model-b"],
      },
      {
        id: "p_h",
        name: "Hermes One",
        platform: "hermes",
        models: ["model-h"],
      },
    ],
    graph: {
      edges: [],
      work_nodes: [work],
      stage_nodes: [stage],
      columns: [],
      runs: [],
      interactions: [],
    },
    updateStage: mocks.updateStage,
    updateNode: mocks.updateNode,
    selectNode: mocks.selectNode,
    retryRun: mocks.retryRun,
  };
});

afterEach(cleanup);

describe("NodeWorkspace", () => {
  it("shows editable stage policy controls for a stage node", async () => {
    render(<NodeWorkspace node={stage} />);

    fireEvent.change(screen.getByLabelText("WIP limit"), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        "s_1",
        expect.objectContaining({
          policy: expect.objectContaining({ wip_limit: 4 }),
        }),
      ),
    );
  });

  it("requires an explicit override before work policy controls appear", () => {
    render(<NodeWorkspace node={work} />);

    expect(screen.getByText("Inherited from Review")).toBeInTheDocument();
    expect(screen.getByText("WIP limit: 2")).toBeInTheDocument();
    expect(screen.queryByLabelText("Platform")).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Override stage policy" }),
    );

    expect(screen.getByLabelText("Platform")).toBeInTheDocument();
  });

  it("returns a cleared work override to inherited policy on save", async () => {
    render(
      <NodeWorkspace
        node={{
          ...work,
          executor_platform: "claude",
          executor_profile_id: "p_1",
          model_override: "model-a",
          reviewer_profile_id: "p_2",
          review_required: true,
          retry_policy: { ...retryPolicy, max_attempts: 9 },
        }}
      />,
    );
    expect(screen.getByLabelText("Platform")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Use inherited policy" }),
    );
    expect(screen.queryByLabelText("Platform")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateNode).toHaveBeenCalledWith(
        "n_1",
        expect.objectContaining({
          executor_platform: null,
          executor_profile_id: null,
          model_override: null,
          reviewer_profile_id: null,
          review_required: false,
          retry_policy: retryPolicy,
        }),
      ),
    );
  });

  it("carries the decomposition grant as a node override on save", async () => {
    render(<NodeWorkspace node={work} />);

    fireEvent.change(screen.getByLabelText("Decomposition"), {
      target: { value: "allow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateNode).toHaveBeenCalledWith(
        "n_1",
        expect.objectContaining({ allow_decompose_override: true }),
      ),
    );
  });

  it("clears the grant back to the stage's answer", async () => {
    render(
      <NodeWorkspace node={{ ...work, allow_decompose_override: true }} />,
    );

    fireEvent.change(screen.getByLabelText("Decomposition"), {
      target: { value: "inherit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateNode).toHaveBeenCalledWith(
        "n_1",
        expect.objectContaining({ allow_decompose_override: null }),
      ),
    );
  });

  it("opens the run console from its own tab, not stacked under the form", () => {
    // The console is where a person goes to watch work happen; under the overview
    // form it was a second scrollbar inside the inspector.
    render(<NodeWorkspace node={work} />);

    expect(
      screen.queryByRole("region", { name: "Run console" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Run" }));

    expect(
      screen.getByRole("region", { name: "Run console" }),
    ).toBeInTheDocument();
  });

  it("holds a tab switch while the form holds an unsaved edit", () => {
    // A tab click is one keystroke away from the textarea somebody just typed in.
    render(<NodeWorkspace node={work} />);

    fireEvent.change(screen.getByDisplayValue(work.title), {
      target: { value: "A renamed task" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Dependencies" }));

    expect(
      screen.getByText("This task has changes you have not saved."),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("keeps the edit when the person chooses to keep editing", () => {
    render(<NodeWorkspace node={work} />);

    fireEvent.change(screen.getByDisplayValue(work.title), {
      target: { value: "A renamed task" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Dependencies" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));

    expect(
      screen.queryByText("This task has changes you have not saved."),
    ).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("A renamed task")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("goes where the person asked once they discard the edit", () => {
    render(<NodeWorkspace node={work} />);

    fireEvent.change(screen.getByDisplayValue(work.title), {
      target: { value: "A renamed task" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Dependencies" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));

    expect(
      screen.queryByText("This task has changes you have not saved."),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Dependencies" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("keeps Save changes disabled until the form holds an edit", () => {
    // A live button on an untouched form asks the reader to re-send what the engine
    // already has, and leaves them unable to tell whether anything changed.
    render(<NodeWorkspace node={work} />);

    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();

    fireEvent.change(screen.getByDisplayValue(work.title), {
      target: { value: "A renamed task" },
    });

    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("offers to delete the task from the inspector, not from the card corner", () => {
    // The delete affordance moved off every card on the board: a mis-aimed click in
    // a corner cost a task, and the corner is where a drag starts.
    boardValue.graph.runs = [];
    render(<NodeWorkspace node={work} />);

    fireEvent.click(screen.getByRole("button", { name: /delete task/i }));

    expect(
      screen.getByRole("dialog", { name: "Delete task" }),
    ).toBeInTheDocument();
  });

  it("keeps interstitial work read-only", () => {
    render(<NodeWorkspace node={{ ...work, stage_node_id: null }} />);

    expect(screen.getByText("Between stages")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Save changes" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Override stage policy" }),
    ).not.toBeInTheDocument();
  });

  it("explains that an active run keeps the executor it started with", () => {
    boardValue.graph.runs = [run()];
    render(
      <NodeWorkspace
        node={{
          ...work,
          executor_platform: "claude",
          executor_profile_id: "p_1",
        }}
      />,
    );

    expect(
      screen.getByText(
        "Run #7 keeps the executor it recorded when it started (Hermes · Hermes One). The change takes effect on the next run.",
      ),
    ).toBeInTheDocument();
  });

  it("names the recorded profile when only the profile differs", () => {
    boardValue.graph.runs = [
      run({ platform: "claude", executor_profile_id: "p_1", model: "model-a" }),
    ];
    render(
      <NodeWorkspace
        node={{
          ...work,
          executor_platform: "claude",
          executor_profile_id: "p_2",
        }}
      />,
    );

    expect(
      screen.getByText(
        "Run #7 keeps the executor it recorded when it started (Claude Code · Executor One). The change takes effect on the next run.",
      ),
    ).toBeInTheDocument();
  });

  it("says nothing when the node and its active run agree", () => {
    boardValue.graph.runs = [
      run({ platform: "claude", executor_profile_id: "p_1", model: "model-a" }),
    ];
    render(<NodeWorkspace node={work} />);

    expect(
      screen.queryByText(/keeps the executor it recorded/),
    ).not.toBeInTheDocument();
  });

  it("offers to retry a settled run on the executor the node records", () => {
    boardValue.graph.runs = [
      run({ status: "failed", platform: "hermes", executor_profile_id: "p_h" }),
    ];
    render(<NodeWorkspace node={work} />);

    // The node inherits the stage's Claude profile, so the failed Hermes attempt
    // is the one to replace.
    expect(
      screen.getByRole("button", { name: "Retry run #7 on Claude Code" }),
    ).toBeInTheDocument();
  });

  it("says nothing when the settled run used the recorded executor", () => {
    boardValue.graph.runs = [
      run({ status: "failed", platform: "claude", executor_profile_id: "p_1" }),
    ];
    render(<NodeWorkspace node={work} />);

    expect(
      screen.queryByRole("button", { name: /Retry run #7/ }),
    ).not.toBeInTheDocument();
  });

  it("retries the run on the platform and profile the node records", () => {
    boardValue.graph.runs = [
      run({ status: "failed", platform: "hermes", executor_profile_id: "p_h" }),
    ];
    render(<NodeWorkspace node={work} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Retry run #7 on Claude Code" }),
    );

    expect(mocks.retryRun).toHaveBeenCalledWith(7, {
      platform: "claude",
      executor_profile_id: "p_1",
    });
  });

  it("shows one tab's content at a time", () => {
    boardValue.graph.work_nodes = [work, downstream];
    boardValue.graph.edges = [];
    render(<NodeWorkspace node={work} />);

    fireEvent.click(screen.getByRole("tab", { name: "Dependencies" }));
    expect(screen.getByText("No dependencies yet.")).toBeInTheDocument();

    // The thread is its own tab: the dependency form underneath it would read as
    // part of the thread, which is how a fall-through branch hides.
    fireEvent.click(screen.getByRole("tab", { name: "Thread" }));
    expect(screen.queryByText("No dependencies yet.")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Ask for a change")).toBeInTheDocument();
  });

  it("keeps a request that was typed while another tab was open", () => {
    boardValue.graph.work_nodes = [work, downstream];
    boardValue.graph.edges = [];
    render(<NodeWorkspace node={work} />);

    fireEvent.click(screen.getByRole("tab", { name: "Thread" }));
    fireEvent.change(screen.getByLabelText("Ask for a change"), {
      target: { value: "Also file the Jira key in the title." },
    });

    // Looking at another tab unmounts the thread; what was typed is the person's
    // work, not the panel's, so it has to still be there when they come back.
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    fireEvent.click(screen.getByRole("tab", { name: "Thread" }));

    expect(screen.getByLabelText("Ask for a change")).toHaveValue(
      "Also file the Jira key in the title.",
    );
  });

  it("reads a file in its own tab, apart from the run answers", () => {
    boardValue.graph.work_nodes = [work];
    boardValue.graph.edges = [];
    render(<NodeWorkspace node={work} />);

    fireEvent.click(screen.getByRole("tab", { name: "Artifacts" }));
    // The files tab is its own surface: the answers the Output tab shows would
    // stand between a reader and the file they opened.
    expect(screen.queryByText("Nothing has run yet")).not.toBeInTheDocument();
    expect(screen.getByText("Reading what this task produced…")).toBeVisible();
  });

  it("keeps the reader in the file while a quote is added to the request", async () => {
    boardValue.graph.work_nodes = [work];
    boardValue.graph.edges = [];
    render(<NodeWorkspace node={work} />);

    const artifacts = screen.getByRole("tab", { name: "Artifacts" });
    fireEvent.click(artifacts);
    fireEvent.click(await screen.findByRole("button", { name: /REVIEW\.txt/ }));
    await screen.findByText("Decision: changes requested.");

    fireEvent.click(screen.getByRole("button", { name: "Quote path" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to request" }));

    // Quoting is reading: the file stays open and the request is written later.
    expect(artifacts).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByText(
        "Added to your request. It is waiting in the Thread tab.",
      ),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: "Thread" }));
    expect(
      (screen.getByLabelText("Ask for a change") as HTMLTextAreaElement).value,
    ).toContain("> file: /ws/artifacts/REVIEW.txt");
  });

  it("labels the tab Dependencies and groups the edges by direction", () => {
    boardValue.graph.work_nodes = [work, downstream, upstream];
    boardValue.graph.edges = [
      edge({
        id: "e_1",
        source_node_id: ids.nodeId("n_1"),
        target_node_id: ids.nodeId("n_2"),
      }),
      edge({
        id: "e_2",
        source_node_id: ids.nodeId("n_3"),
        target_node_id: ids.nodeId("n_1"),
      }),
    ];
    render(<NodeWorkspace node={work} />);

    expect(
      screen.queryByRole("button", { name: "Connections" }),
    ).not.toBeInTheDocument();
    const tab = screen.getByRole("tab", { name: "Dependencies" });
    fireEvent.click(tab);

    expect(tab).toHaveAttribute("aria-selected", "true");
    // Counting reads direction, not a claim about all seven edge types: only
    // `blocks` blocks, so the headings say which end of the edge these are.
    expect(
      screen.getByText("Outgoing", { selector: ".inspector-section-title" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Incoming", { selector: ".inspector-section-title" }),
    ).toBeInTheDocument();
    expect(screen.getByText("blocks Ship release")).toBeInTheDocument();
    expect(screen.getByText("Draft spec blocks this")).toBeInTheDocument();
  });

  it("counts outgoing and incoming dependencies on the header", () => {
    boardValue.graph.work_nodes = [work, downstream, upstream];
    boardValue.graph.edges = [
      edge({
        id: "e_1",
        source_node_id: ids.nodeId("n_1"),
        target_node_id: ids.nodeId("n_2"),
      }),
      edge({
        id: "e_2",
        source_node_id: ids.nodeId("n_1"),
        target_node_id: ids.nodeId("n_3"),
        type: "informs",
        required: false,
      }),
      edge({
        id: "e_3",
        source_node_id: ids.nodeId("n_3"),
        target_node_id: ids.nodeId("n_1"),
      }),
    ];
    render(<NodeWorkspace node={work} />);

    // Two outgoing (one blocks, one informs) and one incoming.
    expect(screen.getByText("2 outgoing · 1 incoming")).toBeInTheDocument();
  });

  it("says nothing about dependencies when the node has no edges", () => {
    const { container } = render(<NodeWorkspace node={work} />);
    fireEvent.click(screen.getByRole("tab", { name: "Dependencies" }));

    // No count line and no group headings: the surface stays quiet rather than
    // claiming "0 outgoing · 0 incoming". Scoped to the header and titles so the
    // picker's type names are not mistaken for a claim.
    expect(container.querySelector(".dependency-count")).toBeNull();
    expect(
      screen.queryByText(/^(Outgoing|Incoming)$/, {
        selector: ".inspector-section-title",
      }),
    ).toBeNull();
  });

  it("offers every edge type in the picker", () => {
    render(<NodeWorkspace node={work} />);
    fireEvent.click(screen.getByRole("tab", { name: "Dependencies" }));

    // The picker reads its options from the same table that gives each type its
    // phrase, so a type cannot be listable in one place and missing here.
    const options = screen
      .getAllByRole("option")
      .map((option) => option.getAttribute("value"));
    expect(options).toEqual(
      expect.arrayContaining(["blocks", "informs", "decomposes"]),
    );
  });

  it("offers no retry while a run is waiting on the user", () => {
    boardValue.graph.runs = [
      run({
        status: "waiting_input",
        platform: "hermes",
        executor_profile_id: "p_h",
      }),
    ];
    render(<NodeWorkspace node={work} />);

    expect(
      screen.queryByRole("button", { name: /Retry run #7/ }),
    ).not.toBeInTheDocument();
    // The waiting run is still live, so it keeps the executor it started with.
    expect(
      screen.getByText(/keeps the executor it recorded/),
    ).toBeInTheDocument();
  });

  it("offers no retry when the recorded platform has no profile", () => {
    boardValue.profiles = boardValue.profiles.filter(
      (profile) => profile.platform !== "hermes",
    );
    boardValue.graph.runs = [
      run({ status: "failed", platform: "hermes", executor_profile_id: "p_h" }),
    ];
    render(
      <NodeWorkspace
        node={{
          ...work,
          executor_platform: "hermes",
          executor_profile_id: null,
        }}
      />,
    );

    expect(
      screen.queryByRole("button", { name: /Retry run #7/ }),
    ).not.toBeInTheDocument();
  });

  it("announces itself as a dialog and holds focus inside it", async () => {
    const opener = document.createElement("button");
    opener.textContent = "opener";
    document.body.append(opener);
    opener.focus();

    render(<NodeWorkspace node={work} />);

    // It covers the board, so it says so and takes focus instead of leaving the
    // keyboard on controls nobody can see.
    const dialog = screen.getByRole("dialog", {
      name: "Workspace for Review change",
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );

    // Tab wraps inside the surface rather than walking the header behind it.
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ];
    const last = focusable[focusable.length - 1]!;
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(focusable[0]);

    // Closing hands focus back to whatever opened the surface.
    mocks.selectNode.mockClear();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(mocks.selectNode).toHaveBeenCalledWith(null);
  });

  it("says nothing once the run has finished", () => {
    boardValue.graph.runs = [run({ status: "completed" })];
    render(
      <NodeWorkspace
        node={{
          ...work,
          executor_platform: "claude",
          executor_profile_id: "p_1",
        }}
      />,
    );

    expect(
      screen.queryByText(/keeps the executor it recorded/),
    ).not.toBeInTheDocument();
  });
});
