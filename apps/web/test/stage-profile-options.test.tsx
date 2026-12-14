// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StageNode } from "@work-graph/contracts";
import type { ProviderProfileSummary } from "../src/lib/types";

let boardValue: {
  profiles: ProviderProfileSummary[];
  updateStage: ReturnType<typeof vi.fn>;
  deleteStage: ReturnType<typeof vi.fn>;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

import { StageSettingsForm } from "../src/components/stage-settings";

const stage = {
  id: "s_1",
  board_id: "b_1",
  kind: "stage",
  type: "stage",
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
} as StageNode;

function profile(id: string, name: string): ProviderProfileSummary {
  return {
    id,
    platform: "hermes",
    name,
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
}

beforeEach(() => {
  boardValue = { profiles: [], updateStage: vi.fn(), deleteStage: vi.fn() };
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("stage executor and reviewer selects", () => {
  it("lists the executor profile as a reviewer and marks it as not independent", () => {
    const executorStage = {
      ...stage,
      stage: {
        ...stage.stage,
        default_executor_profile_id: "pp_hermes",
      },
    } as StageNode;
    boardValue = {
      ...boardValue,
      profiles: [profile("pp_hermes", "Local Hermes")],
    };
    render(<StageSettingsForm stage={executorStage} onSaved={vi.fn()} />);

    // The one profile a person has is still offered as its own reviewer,
    // marked where the choice is made rather than filtered out.
    const reviewer = screen.getByLabelText("Default reviewer");
    expect(
      within(reviewer).getByRole("option", {
        name: "Local Hermes (hermes) — same profile as the executor",
      }),
    ).toBeInTheDocument();

    fireEvent.change(reviewer, { target: { value: "pp_hermes" } });

    expect(
      screen.getByText(
        /This reviewer is the executor’s own profile\. A review from the same model is not independent,/,
      ),
    ).toBeInTheDocument();
    expect(reviewer).toHaveValue("pp_hermes");
  });

  it("lists a profile created in this session without a reload", () => {
    const { rerender } = render(
      <StageSettingsForm stage={stage} onSaved={vi.fn()} />,
    );
    expect(
      screen.queryByRole("option", { name: "Local Hermes (hermes)" }),
    ).not.toBeInTheDocument();

    // The board context appends the created profile; the form reads the
    // context on render, so the next option list already carries it.
    boardValue = {
      ...boardValue,
      profiles: [profile("pp_hermes", "Local Hermes")],
    };
    rerender(<StageSettingsForm stage={stage} onSaved={vi.fn()} />);

    expect(
      screen.getAllByRole("option", { name: "Local Hermes (hermes)" }),
    ).toHaveLength(2);
  });
});
