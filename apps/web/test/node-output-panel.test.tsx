// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Run, WorkNode } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({ nodeOutput: vi.fn() }));

vi.mock("../src/lib/api", () => ({
  api: { nodeOutput: mocks.nodeOutput },
  ApiError: class ApiError extends Error {},
}));

import { NodeOutputPanel } from "../src/components/node-output-panel";

const node = { id: "n_1", kind: "work", title: "Review an epic" } as WorkNode;

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 10,
    node_id: "n_1",
    platform: "hermes",
    model: "deepseek-v4.1-flash",
    role: "worker",
    attempt: 8,
    status: "completed",
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    ended_at: new Date().toISOString(),
    ...overrides,
  } as Run;
}

beforeEach(() => {
  mocks.nodeOutput.mockResolvedValue({
    node_id: "n_1",
    stage: { id: "c_review", name: "Review" },
    runs: [
      {
        run: run(),
        stage: { name: "Decision" },
        answer: {
          summary: "Review delivered.",
          final_text: "Review delivered.",
        },
      },
      {
        run: run({
          id: ids.runId(9),
          status: "failed",
          retry_reason: "provider_failed",
        }),
        stage: { name: "Intake" },
        answer: {
          summary: null,
          final_text: "I have enough evidence to deliver the review.",
        },
      },
    ],
    artifacts: [
      {
        id: "artifact_1",
        run_id: 10,
        name: "REVIEW-PROJ-489.txt",
        media_type: "text/plain",
        size_bytes: 16467,
        status: "available",
        versions: [],
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a task's output", () => {
  it("states each run's verdict beside the answer it ended on", async () => {
    render(<NodeOutputPanel node={node} />);

    // The newest answer is open, labelled with the stage it ran in and a verdict
    // a reader can act on rather than a status enum.
    const newest = await screen.findByRole("article");
    expect(newest).toHaveTextContent("Run #10");
    expect(newest).toHaveTextContent("Decision");
    expect(newest).toHaveTextContent("done");
    expect(newest).toHaveTextContent("Review delivered.");
  });

  it("opens an answer that ran past the clip, in place", async () => {
    // The clipped tail was the part a reader wanted; sending them to the console
    // made them leave the answer they were reading.
    const long = "x".repeat(2_500);
    mocks.nodeOutput.mockResolvedValue({
      node_id: "n_1",
      stage: { id: "c_review", name: "Review" },
      runs: [
        {
          run: run(),
          stage: { name: "Decision" },
          answer: { summary: null, final_text: long },
        },
      ],
      artifacts: [],
    });
    render(<NodeOutputPanel node={node} />);

    const more = await screen.findByRole("button", {
      name: /show full answer/i,
    });
    expect(more).toHaveTextContent("500 more characters");
    expect(screen.queryByText(long)).not.toBeInTheDocument();

    fireEvent.click(more);

    expect(screen.getByText(long)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /show full answer/i }),
    ).not.toBeInTheDocument();
  });

  it("keeps an older answer folded until it is asked for", async () => {
    render(<NodeOutputPanel node={node} />);

    // Eleven expanded answers is a wall; the older runs stay one line each, and
    // they keep the stage they ran in rather than the lane the card sits in now.
    const older = await screen.findByText(/Run #9/);
    const folded = older.closest("details");
    expect(folded).not.toBeNull();
    expect(folded).not.toHaveAttribute("open");
    expect(folded).toHaveTextContent("Intake");
    // The engine's reason is an identifier for the retry rules; the card says
    // what happened.
    expect(folded).toHaveTextContent("the provider stopped");
    expect(folded).not.toHaveTextContent("provider_failed");

    fireEvent.click(folded!.querySelector("summary")!);
    expect(folded).toHaveAttribute("open");
    expect(folded).toHaveTextContent(
      "I have enough evidence to deliver the review.",
    );
  });
});
