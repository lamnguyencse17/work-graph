// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ColumnGuide } from "../src/components/column-guide";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const SHORT = "Do the work.";
const LONG =
  "Read the brief, then the code the brief points at. Run the focused tests before you change anything, and write down what fails and why. When the change is in, run the full suite, typecheck the package you touched, and paste the exact numbers into the summary. Leave a note for the reviewer naming the surfaces you could not verify.";

describe("a lane's guide", () => {
  it("keeps its collapse control after expanding, when nothing is clamped", () => {
    // A real browser removes the clamp on expand, so the element stops
    // overflowing and the observer fires. Measuring at that moment used to clear
    // the flag and unmount the control, stranding the text.
    const clip = (element: Element) =>
      element.classList.contains("expanded") ? 40 : 100;
    const scrollHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    const clientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    const callbacks: (() => void)[] = [];
    const originalObserver = globalThis.ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return clip(this);
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 40,
    });
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    try {
      render(<ColumnGuide text={LONG} />);
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      act(() => {
        callbacks.forEach((callback) => callback());
      });

      expect(
        screen.getByRole("button", { name: "Show less" }),
      ).toBeInTheDocument();
    } finally {
      globalThis.ResizeObserver = originalObserver;
      // jsdom defines these on Element.prototype, so an own property on
      // HTMLElement has to be removed rather than overwritten back.
      if (scrollHeight === undefined) {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
      } else {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollHeight",
          scrollHeight,
        );
      }
      if (clientHeight === undefined) {
        Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
      } else {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          clientHeight,
        );
      }
    }
  });

  it("leaves a short guide unclamped and without a control", () => {
    render(<ColumnGuide text={SHORT} />);

    expect(screen.getByText(SHORT)).toHaveClass("column-guide");
    expect(
      screen.queryByRole("button", { name: "Show more" }),
    ).not.toBeInTheDocument();
  });

  it("offers the whole guide in place and puts it back", () => {
    render(<ColumnGuide text={LONG} />);

    const toggle = screen.getByRole("button", { name: "Show more" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const body = screen.getByText(LONG);
    expect(body).not.toHaveClass("expanded");

    fireEvent.click(toggle);

    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText(LONG)).toHaveClass("expanded");
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-controls",
      body.id,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.getByRole("button", { name: "Show more" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByText(LONG)).not.toHaveClass("expanded");
  });
});
