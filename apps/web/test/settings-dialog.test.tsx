// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StageNode } from "@work-graph/contracts";
import type {
  BoardGraph,
  BoardSummary,
  ProviderProfileSummary,
} from "../src/lib/types";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({
  updateBoardSettings: vi.fn(),
  updateStage: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
  approvalRules: vi.fn(),
  grantApprovalRule: vi.fn(),
  revokeApprovalRule: vi.fn(),
}));

let boardValue: {
  graph: BoardGraph | null;
  profiles: ProviderProfileSummary[];
  updateBoardSettings: typeof mocks.updateBoardSettings;
  updateStage: typeof mocks.updateStage;
  createProfile: typeof mocks.createProfile;
  updateProfile: typeof mocks.updateProfile;
  deleteProfile: typeof mocks.deleteProfile;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

vi.mock("../src/lib/api", async (importOriginal) => ({
  // The tab reads its standing approvals on mount, so this mock supplies them;
  // anything the dialog itself needs comes from the real module.
  ...(await importOriginal<Record<string, unknown>>()),
  api: {
    approvalRules: vi.fn(async () => ({ live: [], rules: [] })),
    grantApprovalRule: vi.fn(),
    revokeApprovalRule: vi.fn(),
  },
}));

import { ApiError } from "../src/lib/api";
import { SettingsDialog } from "../src/components/settings";

const board: BoardSummary = {
  id: ids.boardId("board-1"),
  name: "Release board",
  goal: "Ship the executor configuration.",
  default_executor_profile_id: "pp_hermes",
  default_reviewer_profile_id: null,
  allow_decompose: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const profiles: ProviderProfileSummary[] = [
  {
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
  },
  {
    id: "pp_claude",
    platform: "claude",
    name: "Local Claude",
    models: [{ id: "sonnet-5", effort: null, provider: null }],
    capabilities: {},
    role_defaults: { worker: "sonnet-5", orchestrator: null, reviewer: null },
    role_efforts: { worker: null, orchestrator: null, reviewer: null },
    effort: null,
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
  },
];

const stage: StageNode = {
  id: "s_1",
  board_id: board.id,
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
      executor_override: null,
      wip_limit: null,
      runtime_controlled: false,
      advance_on_complete: null,
      allow_decompose: null,
      allow_browser: null,
      allow_skills: null,
      allowed_skills: [],
      workspace_mode: "shared",
    },
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: {
      max_attempts: 2,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    },
    policy_version: 1,
  },
  metadata: {},
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

function graphWith(value: BoardSummary): BoardGraph {
  return {
    board: value,
    // The duplicate `columns` and `nodes` aliases were deliberately removed.
    stage_nodes: [stage],
    work_nodes: [],
    edges: [],
    runs: [],
    interactions: [],
    readiness: [],
    latest_event_id: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  boardValue = {
    graph: graphWith(board),
    profiles,
    updateBoardSettings: mocks.updateBoardSettings,
    updateStage: mocks.updateStage,
    createProfile: mocks.createProfile,
    updateProfile: mocks.updateProfile,
    deleteProfile: mocks.deleteProfile,
  };
  mocks.updateBoardSettings.mockResolvedValue(board);
  mocks.updateStage.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the one Settings surface", () => {
  it("opens on This board when a board is open and reaches both tabs", () => {
    render(<SettingsDialog onClose={vi.fn()} />);

    expect(screen.getByRole("tab", { name: "This board" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByLabelText("Name")).toHaveValue("Release board");

    fireEvent.click(screen.getByRole("tab", { name: "Executors" }));
    expect(screen.getByRole("tab", { name: "Executors" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByRole("list", { name: "Provider profiles" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "This board" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Release board");
  });

  it("opens on Executors with the board tab disabled and explained when no board is open", () => {
    boardValue.graph = null;
    render(<SettingsDialog onClose={vi.fn()} />);

    expect(screen.getByRole("tab", { name: "Executors" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const boardTab = screen.getByRole("tab", { name: "This board" });
    expect(boardTab).toBeDisabled();
    expect(boardTab).toHaveAttribute(
      "title",
      "Open a board to edit its settings.",
    );
  });

  it("says plainly that provider profiles are global", () => {
    render(<SettingsDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Executors" }));

    expect(
      screen.getByText(
        /Provider profiles are global: every board can use them\./,
      ),
    ).toBeInTheDocument();
  });

  it("creates a profile from the Executors tab", async () => {
    mocks.createProfile.mockResolvedValue(profiles[0]);
    render(<SettingsDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Executors" }));

    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Local Hermes" },
    });
    fireEvent.change(screen.getByLabelText("Add a model the search missed"), {
      target: { value: "gpt-5.4-mini" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));

    await waitFor(() => expect(mocks.createProfile).toHaveBeenCalledOnce());
  });
});

describe("the This board tab", () => {
  it("saves the board name, goal and default executor", async () => {
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Goal"), {
      target: { value: "Ship it." },
    });
    fireEvent.change(screen.getByLabelText("Default executor profile"), {
      target: { value: "pp_claude" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save board settings" }),
    );

    await waitFor(() =>
      expect(mocks.updateBoardSettings).toHaveBeenCalledWith({
        name: "Release board",
        goal: "Ship it.",
        default_executor_profile_id: "pp_claude",
        default_reviewer_profile_id: null,
        allow_decompose: false,
      }),
    );
    // Nothing was changed in the stage defaults, so no stage is rewritten.
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it("turns splitting on for the whole board", async () => {
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.click(screen.getByLabelText("Cards may be split into children"));
    fireEvent.click(
      screen.getByRole("button", { name: "Save board settings" }),
    );

    // The board is the level every stage that names none of its own inherits, so
    // one tick reaches lanes nobody edited.
    await waitFor(() =>
      expect(mocks.updateBoardSettings).toHaveBeenCalledWith(
        expect.objectContaining({ allow_decompose: true }),
      ),
    );
  });

  it("copies the attempt limit to every stage, leaving reviewers alone", async () => {
    const onClose = vi.fn();
    render(<SettingsDialog onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("Default reviewer"), {
      target: { value: "pp_hermes" },
    });
    fireEvent.change(
      screen.getByLabelText("Maximum attempts for every stage"),
      { target: { value: "4" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save board settings" }),
    );

    await waitFor(() => expect(mocks.updateStage).toHaveBeenCalledOnce());
    // The reviewer is the board's own field; only attempts are a bulk edit, and a
    // stage's own reviewer survives it.
    expect(mocks.updateBoardSettings).toHaveBeenCalledWith(
      expect.objectContaining({ default_reviewer_profile_id: "pp_hermes" }),
    );
    expect(mocks.updateStage).toHaveBeenCalledWith(
      stage.id,
      expect.objectContaining({
        retry_policy: expect.objectContaining({ max_attempts: 4 }),
      }),
    );
    expect(mocks.updateStage).toHaveBeenCalledWith(
      stage.id,
      expect.objectContaining({ default_reviewer_profile_id: null }),
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows the engine's refusal and keeps the dialog open", async () => {
    mocks.updateBoardSettings.mockRejectedValue(
      new ApiError(
        400,
        "VALIDATION_ERROR",
        "The profile cannot serve a worker.",
        {
          issues: [
            {
              path: ["default_executor_profile_id"],
              message: "has no worker model",
            },
          ],
        },
      ),
    );
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Save board settings" }),
    );

    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("The profile cannot serve a worker."),
    ).toBeInTheDocument();
    expect(alert).toHaveTextContent(
      "default_executor_profile_id: has no worker model",
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
