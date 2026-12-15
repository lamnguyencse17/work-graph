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
import type { RetryPolicy, StageNode } from "@work-graph/contracts";

const mocks = vi.hoisted(() => ({
  updateStage: vi.fn(),
  listSkills: vi.fn(),
}));

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    profiles: [],
    updateStage: mocks.updateStage,
  }),
}));

vi.mock("@/lib/api", () => ({
  api: { listSkills: mocks.listSkills },
}));

import {
  CreateStageDialog,
  StageSettingsDialog,
} from "../src/components/stage-settings";

const stage = {
  id: "s_review",
  board_id: "board-1",
  kind: "stage",
  type: "stage",
  title: "Review",
  body: "Review completed work.",
  workflow_state: "review",
  stage_node_id: null,
  parent_node_id: null,
  order: 2,
  stage: {
    description: "Review completed work.",
    guide_markdown: "Check the evidence.",
    color_token: "amber",
    icon: "eye",
    policy: {
      allowed_from: ["running"],
      allowed_to: ["done"],
      entry_criteria: [],
      exit_criteria: ["Evidence is attached."],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: [],
      approval_policy: "none",
      approval_condition: null,
      executor_override: null,
      wip_limit: null,
      runtime_controlled: false,
      allow_decompose: null,
      allow_browser: null,
      allow_skills: null,
      allowed_skills: [],
      workspace_mode: "shared",
      advance_on_complete: null,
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateStage.mockResolvedValue(undefined);
  mocks.listSkills.mockResolvedValue({
    skills: [
      { name: "humanizer", description: "Cut AI tells.", source: "hermes" },
      { name: "code-review", description: "Review a diff.", source: "claude" },
    ],
  });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("StageSettingsDialog", () => {
  it("groups the lane's settings under four named sections", () => {
    // Fifteen fields in one column is a form nobody reads: the four sections are what
    // a person scans to find the one thing they came to change.
    render(<StageSettingsDialog stage={stage} onClose={vi.fn()} />);

    const headings = screen
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent?.trim());

    expect(headings.slice(0, 4)).toEqual([
      "The lane",
      "Flow",
      "The gate",
      "Behaviour",
    ]);
    // Every field is inside one of them, not loose in the form.
    for (const label of ["Title", "Approval", "WIP limit", "Browser access"]) {
      expect(screen.getByLabelText(label).closest("section")).not.toBeNull();
    }
  });

  it("saves stage policy edits through the stage update action", async () => {
    const onClose = vi.fn();
    render(<StageSettingsDialog stage={stage} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Acceptance review" },
    });
    fireEvent.change(screen.getByLabelText("WIP limit"), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          // The patch is written with `title`: `name` was the retired
          // column-shaped spelling the stage update no longer accepts.
          title: "Acceptance review",
          policy: expect.objectContaining({ wip_limit: 4 }),
        }),
      ),
    );
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("lets the lane decide splitting, or leave it to the board", async () => {
    render(<StageSettingsDialog stage={stage} onClose={vi.fn()} />);

    // The stage half of the grant had no control at all, so a lane could only be
    // granted splitting through the API.
    fireEvent.change(screen.getByLabelText("Decomposition"), {
      target: { value: "allow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          policy: expect.objectContaining({ allow_decompose: true }),
        }),
      ),
    );
  });

  it("hands a lane back to the board's answer", async () => {
    render(<StageSettingsDialog stage={stage} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Decomposition"), {
      target: { value: "inherit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    // Null is how a lane says "ask the board", which is what the stage shipped
    // with; saving it back must not pin the lane to a value.
    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          policy: expect.objectContaining({ allow_decompose: null }),
        }),
      ),
    );
  });

  it("crawls the skills into a selection and saves the one ticked", async () => {
    // The list is the engine's crawl, not a text box: a person picks a skill this
    // machine actually has.
    render(<StageSettingsDialog stage={stage} onClose={vi.fn()} />);

    const humanizer = await screen.findByRole("checkbox", {
      name: /humanizer/,
    });
    fireEvent.click(humanizer);
    fireEvent.change(screen.getByLabelText("Skill access"), {
      target: { value: "allow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          policy: expect.objectContaining({
            allow_skills: true,
            allowed_skills: ["humanizer"],
            workspace_mode: "shared",
          }),
        }),
      ),
    );
  });

  it("grants browser access to a lane", async () => {
    render(<StageSettingsDialog stage={stage} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Browser access"), {
      target: { value: "allow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          policy: expect.objectContaining({ allow_browser: true }),
        }),
      ),
    );
  });

  it("names no skill when the lane refuses skills", async () => {
    const withSkills = {
      ...stage,
      stage: {
        ...stage.stage,
        policy: {
          ...stage.stage.policy,
          allowed_skills: ["humanizer"],
          workspace_mode: "shared",
        },
      },
    } as StageNode;

    render(<StageSettingsDialog stage={withSkills} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Skill access"), {
      target: { value: "deny" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    // The contract refuses a selection beside `allow_skills: false`; the form
    // clears it instead of writing a pair the engine would reject.
    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          policy: expect.objectContaining({
            allow_skills: false,
            allowed_skills: [],
            workspace_mode: "shared",
          }),
        }),
      ),
    );
  });

  it("saves the artifacts, checks and approval a stage enforces", async () => {
    // The engine refuses a transition on this policy; a panel that cannot see or
    // set it reads as the app being arbitrary.
    render(<StageSettingsDialog stage={stage} onClose={vi.fn()} />);

    fireEvent.change(
      screen.getByLabelText("Required artifacts (one per line)"),
      {
        target: { value: "report.md\nscreenshot.png" },
      },
    );
    fireEvent.change(screen.getByLabelText("Required checks (one per line)"), {
      target: { value: "pnpm check" },
    });
    fireEvent.change(screen.getByLabelText("Approval"), {
      target: { value: "human_required" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          policy: expect.objectContaining({
            required_artifacts: ["report.md", "screenshot.png"],
            required_checks: ["pnpm check"],
            approval_policy: "human_required",
            approval_condition: null,
          }),
        }),
      ),
    );
  });

  it("keeps a condition only while the policy stays conditional", async () => {
    const conditional = {
      ...stage,
      stage: {
        ...stage.stage,
        policy: {
          ...stage.stage.policy,
          approval_policy: "conditional" as const,
          approval_condition: {
            fact: "artifact_count",
            operator: "gte" as const,
            value: 2,
          },
        },
      },
    } as typeof stage;

    render(<StageSettingsDialog stage={conditional} onClose={vi.fn()} />);
    expect(
      screen.getByText(/Conditional on artifact_count gte 2/),
    ).toBeVisible();

    fireEvent.change(screen.getByLabelText("Approval"), {
      target: { value: "none" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          policy: expect.objectContaining({
            approval_policy: "none",
            approval_condition: null,
          }),
        }),
      ),
    );
  });

  it("preserves hidden retry controls and allows zero attempts", async () => {
    const retry: RetryPolicy = {
      ...stage.stage.retry_policy,
      auto_retry: true,
      prefer_checkpoint_resume: true,
      requires_human_approval: true,
      allowed_platforms: ["hermes", "claude"],
      allowed_models: ["model-a"],
      non_retriable_reasons: ["permission_denied"],
    };
    render(
      <StageSettingsDialog
        stage={{
          ...stage,
          stage: { ...stage.stage, retry_policy: retry },
        }}
        onClose={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Maximum attempts"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stage" }));

    await waitFor(() =>
      expect(mocks.updateStage).toHaveBeenCalledWith(
        stage.id,
        expect.objectContaining({
          retry_policy: { ...retry, max_attempts: 0 },
        }),
      ),
    );
  });
});

describe("CreateStageDialog", () => {
  it("creates an explicit canonical stage with required configuration", async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <CreateStageDialog
        boardId="board-1"
        onClose={onClose}
        onCreate={onCreate}
      />,
    );

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "QA" },
    });
    fireEvent.change(screen.getByLabelText("Workflow state"), {
      target: { value: "qa" },
    });
    fireEvent.change(screen.getByLabelText("Guide"), {
      target: { value: "Verify the release." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create stage" }));

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          board_id: "board-1",
          kind: "stage",
          title: "QA",
          workflow_state: "qa",
          stage: expect.objectContaining({
            guide_markdown: "Verify the release.",
            policy_version: 1,
          }),
        }),
      ),
    );
    expect(onClose).toHaveBeenCalledOnce();
  });
});
