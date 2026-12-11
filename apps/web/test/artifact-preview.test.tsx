// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactPreview } from "../src/components/artifact-preview";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("an artifact preview", () => {
  it("reprints a JSON file with indentation instead of one long line", () => {
    render(
      <ArtifactPreview
        name="PROJ-489.json"
        path="/ws/artifacts/PROJ-489.json"
        text={'{"key":"PROJ-489","score":7}'}
        truncated={false}
        onQuote={null}
      />,
    );

    // The two-space form is what makes it readable; the compact source is gone.
    expect(screen.getByText(/"key": "PROJ-489"/)).toBeVisible();
    expect(screen.queryByText(/\{"key":"PROJ-489"/)).toBeNull();
  });

  it("renders a markdown file's headings and list items as elements", () => {
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.md"
        path="/ws/artifacts/REVIEW-PROJ-489.md"
        text={"## Findings\n\n- One wording issue\n- One missing check"}
        truncated={false}
        onQuote={null}
      />,
    );

    expect(
      screen.getByRole("heading", { level: 2, name: "Findings" }),
    ).toBeVisible();
    expect(screen.getByText("One wording issue")).toBeVisible();
  });

  it("keeps markdown that contains a tag as text, never as markup", () => {
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.md"
        path="/ws/artifacts/REVIEW-PROJ-489.md"
        text={"<img src=x onerror=alert(1)>"}
        truncated={false}
        onQuote={null}
      />,
    );

    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows a plain text file as it is", () => {
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.txt"
        path="/ws/artifacts/REVIEW-PROJ-489.txt"
        text={"line one\nline two"}
        truncated={false}
        onQuote={null}
      />,
    );

    expect(screen.getByText(/line one/)).toBeVisible();
  });

  it("copies the shown text and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    render(
      <ArtifactPreview
        name="PROJ-489.json"
        path="/ws/artifacts/PROJ-489.json"
        text={'{"a":1}'}
        truncated={false}
        onQuote={null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('{\n  "a": 1\n}'),
    );
    expect(await screen.findByText("Copied")).toBeVisible();
  });

  it("opens a box on the selection and adds it to the request on Enter", () => {
    const onQuote = vi.fn();
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.txt"
        path="/ws/artifacts/REVIEW-PROJ-489.txt"
        text={"Section one.\nSection two is the part that matters."}
        truncated={false}
        onQuote={onQuote}
      />,
    );

    // The reader highlights one line inside the preview, which is what a request
    // about that line should carry — not sixteen kilobytes of report.
    const body = document.querySelector(".artifact-preview-text")!;
    const range = document.createRange();
    range.selectNodeContents(body);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.mouseUp(body);

    fireEvent.click(screen.getByRole("button", { name: "Quote selection" }));

    // The box is seeded with the passage and nothing is sent yet: the reader gets
    // to say what they want about it before it becomes a request.
    const box = screen.getByLabelText("Add to your request");
    expect(box).toHaveValue(
      "> from REVIEW-PROJ-489.txt\n\nSection one.\nSection two is the part that matters.",
    );
    expect(onQuote).not.toHaveBeenCalled();

    fireEvent.change(box, {
      target: {
        value: `${(box as HTMLTextAreaElement).value}\n\nFix only the second line.`,
      },
    });
    fireEvent.keyDown(box, { key: "Enter" });

    expect(onQuote).toHaveBeenCalledWith(
      "> from REVIEW-PROJ-489.txt\n\nSection one.\nSection two is the part that matters.\n\nFix only the second line.",
    );
    expect(screen.queryByLabelText("Add to your request")).toBeNull();
    expect(
      screen.getByText(
        "Added to your request. It is waiting in the Thread tab.",
      ),
    ).toBeVisible();
  });

  it("closes the box on Escape without quoting", () => {
    const onQuote = vi.fn();
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.txt"
        path="/ws/artifacts/REVIEW-PROJ-489.txt"
        text={"Decision: changes requested."}
        truncated={false}
        onQuote={onQuote}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Quote path" }));
    const box = screen.getByLabelText("Add to your request");
    fireEvent.keyDown(box, { key: "Escape" });

    expect(screen.queryByLabelText("Add to your request")).toBeNull();
    expect(onQuote).not.toHaveBeenCalled();
  });

  it("keeps a newline in the box until the quote is added", () => {
    const onQuote = vi.fn();
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.txt"
        path="/ws/artifacts/REVIEW-PROJ-489.txt"
        text={"Decision: changes requested."}
        truncated={false}
        onQuote={onQuote}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Quote path" }));
    const box = screen.getByLabelText("Add to your request");
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });

    // Shift+Enter is a new line in the quote, not a send.
    expect(onQuote).not.toHaveBeenCalled();
    expect(box).toBeVisible();
  });

  it("offers nothing to quote until something is selected", () => {
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.txt"
        path="/ws/artifacts/REVIEW-PROJ-489.txt"
        text={"Decision: changes requested."}
        truncated={false}
        onQuote={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Quote selection" }),
    ).toBeDisabled();
  });

  it("quotes the file's path instead of pasting the whole file", () => {
    const onQuote = vi.fn();
    render(
      <ArtifactPreview
        name="REVIEW-PROJ-489.txt"
        path="/ws/artifacts/REVIEW-PROJ-489.txt"
        text={"Decision: changes requested."}
        truncated={false}
        onQuote={onQuote}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Quote path" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to request" }));

    // The run opens the file itself; the request carries where it is.
    expect(onQuote).toHaveBeenCalledWith(
      "> file: /ws/artifacts/REVIEW-PROJ-489.txt",
    );
  });
});
