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
import type { Run, WorkNode } from "@work-graph/contracts";
import { api } from "../src/lib/api";
import { HumanActionNotice } from "../src/components/human-action-notice";

function card(note: Record<string, unknown> | null): WorkNode {
  return {
    id: "n_handoff",
    metadata: note === null ? {} : { human_required: note },
  } as unknown as WorkNode;
}

function run(id: number): Run {
  return { id, status: "completed" } as unknown as Run;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the human hand-off", () => {
  it("names a sign-in, opens its page, and says the browser keeps it", async () => {
    const openBrowser = vi
      .spyOn(api, "openBrowser")
      .mockResolvedValue({
        opened: true,
        url: "https://app.example.com/login",
      });

    render(
      <HumanActionNotice
        node={card({
          run_id: 7,
          kind: "login",
          url: "https://app.example.com/login?next=%2Freports",
          host: "app.example.com",
          instruction: "sign in as the reporting user",
        })}
        run={run(7)}
      />,
    );

    expect(
      screen.getByText(/Sign-in needed · app\.example\.com/),
    ).toBeVisible();
    expect(screen.getByText(/sign in as the reporting user/)).toBeVisible();
    expect(
      screen.getByText("https://app.example.com/login?next=%2Freports"),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /Open the page/ }));

    await waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(1));
    expect(openBrowser).toHaveBeenCalledWith(
      "https://app.example.com/login?next=%2Freports",
    );
    expect(
      await screen.findByText(/The page opened in the browser the agent uses/),
    ).toBeVisible();
  });

  it("names a step that has no page and offers nothing to open", () => {
    render(
      <HumanActionNotice
        node={card({
          run_id: 7,
          kind: "mfa",
          url: null,
          host: null,
          instruction: "read the code from the authenticator app",
        })}
        run={run(7)}
      />,
    );

    expect(screen.getByText("One-time code needed")).toBeVisible();
    expect(
      screen.getByText(/read the code from the authenticator app/),
    ).toBeVisible();
    // Nothing to open, so no button: a card that offered one would send the
    // person to a page that never asked them for anything.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows nothing once a later run exists", () => {
    render(
      <HumanActionNotice
        node={card({
          run_id: 7,
          kind: "captcha",
          url: "https://app.example.com/check",
          host: "app.example.com",
          instruction: "solve the check",
        })}
        run={run(8)}
      />,
    );

    expect(screen.queryByText(/Human check needed/)).toBeNull();
  });

  it("reports the engine's refusal when the browser is not reachable", async () => {
    vi.spyOn(api, "openBrowser").mockRejectedValue(
      new Error(
        "The browser the agent uses did not answer at http://127.0.0.1:9222. Start it and try again.",
      ),
    );

    render(
      <HumanActionNotice
        node={card({
          run_id: 7,
          kind: "payment",
          url: "https://app.example.com/pay",
          host: "app.example.com",
          instruction: "confirm the card payment",
        })}
        run={run(7)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Open the page/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /did not answer at http:\/\/127\.0\.0\.1:9222/,
    );
  });
});
