// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "../src/lib/attention";
import { AttentionInbox } from "../src/components/attention-inbox";

afterEach(cleanup);

function item(overrides: Partial<AttentionItem> = {}): AttentionItem {
  return {
    id: "interaction:i_1",
    kind: "needs_input",
    node_id: "n_1",
    node_title: "Schema",
    run_id: 1,
    attempt: 1,
    retry_reason: null,
    request_title: "Pick a storage engine",
    request_prompt: "Should workflow metadata live in SQLite?",
    ...overrides,
  };
}

describe("AttentionInbox", () => {
  it("says nothing needs a human when the list is empty", () => {
    render(
      <AttentionInbox items={[]} onSelect={vi.fn()} onAcknowledge={vi.fn()} />,
    );

    expect(screen.getByText("Nothing needs a human right now.")).toBeVisible();
  });

  it("composes the input copy from the item's request", () => {
    render(
      <AttentionInbox
        items={[item()]}
        onSelect={vi.fn()}
        onAcknowledge={vi.fn()}
      />,
    );

    expect(
      screen.getByText("Input needed: Pick a storage engine"),
    ).toBeVisible();
    expect(
      screen.getByText("Should workflow metadata live in SQLite?"),
    ).toBeVisible();
    expect(screen.getByText("1 item")).toBeVisible();
  });

  it("renders the retry reason the engine recorded", () => {
    render(
      <AttentionInbox
        items={[
          item({
            id: "failed:4",
            kind: "failed_retriable",
            node_id: "n_2",
            node_title: "Parser",
            run_id: 4,
            request_title: null,
            request_prompt: null,
            retry_reason: "Provider exited before the first result.",
          }),
        ]}
        onSelect={vi.fn()}
        onAcknowledge={vi.fn()}
      />,
    );

    expect(screen.getByText("Retry available: Parser")).toBeVisible();
    expect(
      screen.getByText("Provider exited before the first result."),
    ).toBeVisible();
  });

  it("deep-links an attention item to its node", () => {
    const onSelect = vi.fn();
    render(
      <AttentionInbox
        items={[item()]}
        onSelect={onSelect}
        onAcknowledge={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Input needed: Pick a storage engine (Schema)",
      }),
    );

    expect(onSelect).toHaveBeenCalledWith("n_1");
  });

  it("offers dismissal only for an unseen completion", () => {
    render(
      <AttentionInbox
        items={[
          item(),
          item({
            id: "failed:4",
            kind: "failed_retriable",
            node_id: "n_2",
            node_title: "Parser",
            run_id: 4,
            request_title: null,
            request_prompt: null,
          }),
        ]}
        onSelect={vi.fn()}
        onAcknowledge={vi.fn()}
      />,
    );

    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: /^Dismiss completion/ }),
    ).toBeNull();
  });

  it("acknowledges a completion without selecting it", () => {
    const onSelect = vi.fn();
    const onAcknowledge = vi.fn();
    render(
      <AttentionInbox
        items={[
          item({
            id: "completed:7",
            kind: "completed_unseen",
            node_title: "Docs",
            run_id: 7,
            attempt: 2,
            request_title: null,
            request_prompt: null,
          }),
        ]}
        onSelect={onSelect}
        onAcknowledge={onAcknowledge}
      />,
    );

    expect(
      screen.getByText("Attempt 2 finished; open the node to review it."),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss completion for Docs" }),
    );

    expect(onAcknowledge).toHaveBeenCalledWith(7);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
