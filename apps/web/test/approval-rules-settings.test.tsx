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

const mocks = vi.hoisted(() => ({
  approvalRules: vi.fn(),
  grantApprovalRule: vi.fn(),
  revokeApprovalRule: vi.fn(),
}));

vi.mock("../src/lib/api", () => ({
  api: {
    approvalRules: mocks.approvalRules,
    grantApprovalRule: mocks.grantApprovalRule,
    revokeApprovalRule: mocks.revokeApprovalRule,
  },
  ApiError: class ApiError extends Error {},
}));

import { ApprovalRules } from "../src/components/settings/board-tab";

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: "ar_1",
    boardId: "b_1",
    pattern: "pnpm test",
    createdBy: "human_local",
    createdAt: "2026-12-01T00:00:00.000Z",
    revokedBy: null,
    revokedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.approvalRules.mockResolvedValue({
    live: ["pnpm test"],
    rules: [rule()],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the board's standing approvals", () => {
  it("lists what the board has been told not to stop for, and revokes it", async () => {
    mocks.revokeApprovalRule.mockResolvedValue({ rule: rule() });

    render(<ApprovalRules boardId="b_1" />);

    expect(await screen.findByText("pnpm test")).toBeVisible();
    expect(screen.getByText("1 command is approved in advance.")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));

    await waitFor(() =>
      expect(mocks.revokeApprovalRule).toHaveBeenCalledWith("b_1", "pnpm test"),
    );
  });

  it("keeps a withdrawn rule on the record, without a button to withdraw it twice", async () => {
    mocks.approvalRules.mockResolvedValue({
      live: [],
      rules: [
        rule({
          revokedBy: "human_local",
          revokedAt: "2026-12-02T00:00:00.000Z",
        }),
      ],
    });

    render(<ApprovalRules boardId="b_1" />);

    expect(await screen.findByText("Revoked")).toBeVisible();
    // A rule already withdrawn has nothing left to withdraw; a button would
    // invite a press the engine answers with "not live".
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
  });

  it("shows the engine's refusal in the operator's own terms", async () => {
    mocks.approvalRules.mockResolvedValue({ live: [], rules: [] });
    mocks.grantApprovalRule.mockRejectedValue(
      new Error(
        "A rule matches a single command. Wildcards and pattern syntax are not allowed.",
      ),
    );

    render(<ApprovalRules boardId="b_1" />);

    fireEvent.change(await screen.findByPlaceholderText("pnpm test"), {
      target: { value: "pnpm *" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Approve this command" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Wildcards and pattern syntax are not allowed/,
    );
    // Nothing was stored, so the list must not gain an entry.
    expect(screen.getByText(/Nothing is approved in advance/)).toBeVisible();
  });

  it("says nothing is approved when the board holds no rules", async () => {
    mocks.approvalRules.mockResolvedValue({ live: [], rules: [] });

    render(<ApprovalRules boardId="b_1" />);

    expect(
      await screen.findByText(/Nothing is approved in advance/),
    ).toBeVisible();
  });
});
