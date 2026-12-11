// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPicker, modelName } from "@/components/model-picker";

const models = [
  { id: "deepseek-v4.1-flash:1017", provider: "ollama.com" },
  { id: "gemma4:31b", provider: "ollama.com" },
  { id: "anthropic/claude-opus-5.5", provider: "openrouter" },
];

afterEach(cleanup);

describe("model picker", () => {
  it("reads a model id as words", () => {
    expect(modelName({ id: "deepseek-v4.1-flash:1017" })).toBe(
      "Deepseek v4.1 flash",
    );
    expect(modelName({ id: "anthropic/claude-opus-5.5" })).toBe(
      "Claude opus 5.5",
    );
    expect(modelName({ id: "gemma4:31b", label: "Gemma 4 (31b)" })).toBe(
      "Gemma 4 (31b)",
    );
  });

  it("names the provider beside the model it chose", () => {
    render(
      <ModelPicker
        label="Model"
        value="gemma4:31b"
        models={models}
        onChange={() => {}}
        emptyLabel="Profile default"
        groupFallback="This profile"
      />,
    );

    expect(screen.getByText("Gemma4 31b")).toBeInTheDocument();
    expect(screen.getByText("ollama.com")).toBeInTheDocument();
  });

  it("names where each choice comes from", () => {
    render(
      <ModelPicker
        label="Model"
        value={null}
        models={models}
        onChange={() => {}}
        emptyLabel="Profile default"
        groupFallback="This profile"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Model/ }));

    // Two models, two providers: each row says which one it is.
    expect(screen.getAllByText("ollama.com")).toHaveLength(2);
    expect(screen.getByText("openrouter")).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(4);
  });

  it("narrows the list to what the search says", () => {
    render(
      <ModelPicker
        label="Model"
        value={null}
        models={models}
        onChange={() => {}}
        emptyLabel="Profile default"
        groupFallback="This profile"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Model/ }));
    fireEvent.change(screen.getByLabelText("Search model models"), {
      target: { value: "openrouter" },
    });

    expect(
      screen.getByRole("option", { name: /Claude opus 5.5/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /Gemma4 31b/ }),
    ).not.toBeInTheDocument();
  });

  it("reports the chosen id, and null for the empty entry", () => {
    const onChange = vi.fn();
    render(
      <ModelPicker
        label="Model"
        value={null}
        models={models}
        onChange={onChange}
        emptyLabel="Profile default"
        groupFallback="This profile"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Model/ }));
    fireEvent.click(screen.getByRole("option", { name: /Gemma4 31b/ }));
    expect(onChange).toHaveBeenCalledWith("gemma4:31b");

    fireEvent.click(screen.getByRole("button", { name: /Model/ }));
    fireEvent.click(screen.getByRole("option", { name: "Profile default" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
