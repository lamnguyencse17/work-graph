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
import type { WorkNode } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  nodeOutput: vi.fn(),
  artifactContent: vi.fn(),
  artifactVersionContent: vi.fn(),
}));

vi.mock("../src/lib/api", () => ({
  api: {
    nodeOutput: mocks.nodeOutput,
    artifactContent: mocks.artifactContent,
    artifactVersionContent: mocks.artifactVersionContent,
  },
  ApiError: class ApiError extends Error {},
}));

import { NodeArtifactsPanel } from "../src/components/node-artifacts-panel";

const node = { id: "n_1", kind: "work", title: "Review an epic" } as WorkNode;

beforeEach(() => {
  mocks.nodeOutput.mockResolvedValue({
    node_id: "n_1",
    stage: { id: "c_review", name: "Review" },
    runs: [],
    artifacts: [
      {
        id: "artifact_1",
        run_id: 10,
        name: "REVIEW-PROJ-489.txt",
        path: "/ws/artifacts/REVIEW-PROJ-489.txt",
        media_type: "text/plain",
        size_bytes: 16467,
        status: "available",
        versions: [],
      },
    ],
  });
  mocks.artifactContent.mockResolvedValue({
    id: "artifact_1",
    name: "REVIEW-PROJ-489.txt",
    media_type: "text/plain",
    size_bytes: 16467,
    text: "the deliverable",
    truncated: false,
  });
  mocks.artifactVersionContent.mockResolvedValue({
    id: "artifactv_1",
    name: "REVIEW-PROJ-489.txt",
    media_type: "text/plain",
    size_bytes: 16420,
    text: "the earlier copy",
    truncated: false,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a task's artifacts", () => {
  it("opens a file's text without leaving the task", async () => {
    render(<NodeArtifactsPanel node={node} />);

    const file = await screen.findByRole("button", {
      name: /REVIEW-PROJ-489\.txt/,
    });
    fireEvent.click(file);

    // A file with no recorded versions is one copy: the artifact row is what opens.
    await waitFor(() =>
      expect(mocks.artifactContent).toHaveBeenCalledWith("artifact_1"),
    );
    expect(await screen.findByText("the deliverable")).toBeVisible();
  });

  it("quotes a path from the file it was opened from", async () => {
    const onQuote = vi.fn();
    render(<NodeArtifactsPanel node={node} onQuote={onQuote} />);

    fireEvent.click(
      await screen.findByRole("button", { name: /REVIEW-PROJ-489/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Quote path" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add to request" }),
    );

    expect(onQuote).toHaveBeenCalledWith(
      "> file: /ws/artifacts/REVIEW-PROJ-489.txt",
    );
  });
});

describe("every copy of a file, not only the newest", () => {
  it("groups the copies by the run that wrote them, newest run open first", async () => {
    mocks.nodeOutput.mockResolvedValue({
      node_id: "n_1",
      stage: { id: "c_1", name: "Decision" },
      runs: [],
      artifacts: [
        {
          id: "artifact_1",
          run_id: 19,
          name: "REVIEW-PROJ-489.txt",
          path: "/ws/artifacts/REVIEW-PROJ-489.txt",
          media_type: "text/plain",
          size_bytes: 29164,
          status: "available",
          versions: [
            {
              id: "artifactv_13",
              run_id: 13,
              version: 1,
              size_bytes: 16467,
              media_type: "text/plain",
              created_at: "2026-12-08T20:00:00.000Z",
            },
            {
              id: "artifactv_19",
              run_id: 19,
              version: 2,
              size_bytes: 29164,
              media_type: "text/plain",
              created_at: "2026-12-08T23:00:00.000Z",
            },
          ],
        },
      ],
    });

    render(<NodeArtifactsPanel node={node} />);

    // Two runs wrote this name, so there are two groups rather than two equal
    // chips: the reader sees which run left the copy in front of them.
    const newest = await screen.findByText("Run #19");
    const older = screen.getByText("Run #13");
    expect(newest).toBeVisible();
    expect(older).toBeVisible();
    expect(newest.closest("details")?.open).toBe(true);
    expect(older.closest("details")?.open).toBe(false);
  });

  it("opens the copy from the run that wrote it, not the newest bytes", async () => {
    mocks.nodeOutput.mockResolvedValue({
      node_id: "n_1",
      stage: { id: "c_1", name: "Decision" },
      runs: [],
      artifacts: [
        {
          id: "artifact_1",
          run_id: 19,
          name: "REVIEW-PROJ-489.txt",
          path: "/ws/artifacts/REVIEW-PROJ-489.txt",
          media_type: "text/plain",
          size_bytes: 29164,
          status: "available",
          versions: [
            {
              id: "artifactv_13",
              run_id: 13,
              version: 1,
              size_bytes: 16467,
              media_type: "text/plain",
              created_at: "2026-12-08T20:00:00.000Z",
            },
            {
              id: "artifactv_19",
              run_id: 19,
              version: 2,
              size_bytes: 29164,
              media_type: "text/plain",
              created_at: "2026-12-08T23:00:00.000Z",
            },
          ],
        },
      ],
    });

    render(<NodeArtifactsPanel node={node} />);

    const older = (await screen.findByText("Run #13")).closest("details");
    fireEvent.click(await screen.findByText("Run #13"));
    // Scope to the older group: the same name is in both, and the copy that opens
    // has to be the one this group names.
    fireEvent.click(
      within(older as HTMLElement).getByRole("button", {
        name: /REVIEW-PROJ-489\.txt/,
      }),
    );

    // The older copy is read through its own version, not the row that moved on.
    await waitFor(() =>
      expect(mocks.artifactVersionContent).toHaveBeenCalledWith("artifactv_13"),
    );
    expect(await screen.findByText("the earlier copy")).toBeVisible();
  });
});
