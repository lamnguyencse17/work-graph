// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoardGraph } from "../src/lib/types";
import { splitEdgeForInsertion } from "../src/lib/edge-insertion";
import { InsertNodeDialog } from "../src/components/create-dialogs";
import * as ids from "./support/ids";

afterEach(cleanup);

const edge: BoardGraph["edges"][number] = {
  id: "e_1",
  board_id: ids.boardId("b_1"),
  source_node_id: ids.nodeId("n_a"),
  target_node_id: ids.nodeId("n_c"),
  type: "blocks",
  required: true,
  label: "delivery",
  metadata: {},
  created_at: "2026-01-01T00:00:00.000Z",
};

describe("insert between stages", () => {
  it("splits one edge into source-to-inserted and inserted-to-target", () => {
    expect(splitEdgeForInsertion(edge, "n_b")).toEqual([
      {
        board_id: "b_1",
        source_node_id: "n_a",
        target_node_id: "n_b",
        type: "blocks",
        required: true,
        label: "delivery",
      },
      {
        board_id: "b_1",
        source_node_id: "n_b",
        target_node_id: "n_c",
        type: "blocks",
        required: true,
        label: "delivery",
      },
    ]);
  });

  it("submits the inserted node identity without stage placement", async () => {
    const onInsert = vi.fn().mockResolvedValue(undefined);
    render(
      <InsertNodeDialog
        sourceTitle="First"
        targetTitle="Third"
        onClose={vi.fn()}
        onInsert={onInsert}
      />,
    );

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Second" },
    });
    fireEvent.change(screen.getByLabelText("Goal"), {
      target: { value: "Bridge the delivery." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Insert node" }));

    expect(onInsert).toHaveBeenCalledWith({
      title: "Second",
      body: "Bridge the delivery.",
    });
  });

  it("keeps the dialog open and shows the failure message", async () => {
    const onClose = vi.fn();
    const onInsert = vi.fn().mockRejectedValue(new Error("Edge rejected."));
    render(
      <InsertNodeDialog
        sourceTitle="First"
        targetTitle="Third"
        onClose={onClose}
        onInsert={onInsert}
      />,
    );

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Second" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Insert node" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Edge rejected.",
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
