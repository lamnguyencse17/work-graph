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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfileSummary } from "../src/lib/types";

const mocks = vi.hoisted(() => ({
  listPlatforms: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
}));

let boardValue: {
  graph: null;
  profiles: ProviderProfileSummary[];
  createProfile: typeof mocks.createProfile;
  updateProfile: ReturnType<typeof vi.fn>;
  deleteProfile: ReturnType<typeof vi.fn>;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof apiModule>();
  return {
    ...actual,
    api: { ...actual.api, listPlatforms: mocks.listPlatforms },
  };
});

import { ApiError } from "../src/lib/api";
import { SettingsDialog } from "../src/components/settings";
import type * as apiModule from "../src/lib/api";

const profile: ProviderProfileSummary = {
  id: "pp_hermes",
  platform: "hermes",
  name: "Local Hermes",
  models: [{ id: "gpt-5.4-mini", effort: null, provider: null }],
  capabilities: {},
  role_defaults: { worker: "gpt-5.4-mini", orchestrator: null, reviewer: null },
  role_efforts: { worker: null, orchestrator: null, reviewer: null },
  effort: null,
  tool_permissions: {
    allowed_tools: [],
    denied_tools: [],
    filesystem_scope: "workspace",
    network_access: false,
  },
};

const detection = {
  platforms: [
    {
      platform: "hermes",
      binary: {
        path: "/Users/someone/.local/bin/hermes",
        source: "known_directory",
      },
      models: [
        {
          id: "deepseek-v4.1-flash:1017",
          source: "configured",
          provider: null,
        },
        { id: "glm-5.3-flash", source: "endpoint", provider: "ollama.com" },
      ],
      effort_levels: [
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ],
    },
    {
      platform: "claude",
      binary: { path: "claude", source: "not_found" },
      models: [{ id: "sonnet", source: "documented" }],
      effort_levels: ["low", "medium", "high", "xhigh", "max"],
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  boardValue = {
    graph: null,
    profiles: [profile],
    createProfile: mocks.createProfile,
    updateProfile: mocks.updateProfile,
    deleteProfile: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function openAddProfile() {
  render(<SettingsDialog onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Add profile" }));
}

describe("model and effort detection", () => {
  it("finds the models on its own and puts them in the role pickers", async () => {
    mocks.listPlatforms.mockResolvedValue(detection);
    openAddProfile();

    // Nobody types an id and nobody presses a button: opening the form asks once.
    await waitFor(() =>
      expect(
        screen.getByText("Reading 2 models this machine can run, below."),
      ).toBeInTheDocument(),
    );
    expect(mocks.listPlatforms).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: /Worker model/ }));
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Deepseek v4.1 flash"),
        expect.stringContaining("Glm 5.3 flash"),
      ]),
    );

    // Effort sits beside the role that runs it, and offers what the CLI says.
    const effort = screen.getByLabelText("Worker model effort");
    expect(
      within(effort).getByRole("option", { name: "ultra" }),
    ).toBeInTheDocument();
  });

  it("names a quiet failure as a note and keeps the way forward", async () => {
    mocks.listPlatforms.mockRejectedValue(
      new ApiError(500, "DETECTION_FAILED", "The platform probe failed."),
    );
    openAddProfile();

    // The pass the form makes by itself is not an error the person caused.
    const note = await screen.findByText(/The platform probe failed\./);
    expect(note).not.toHaveAttribute("role", "alert");

    // With nothing found, naming a model is still possible.
    fireEvent.change(screen.getByLabelText("Add a model the search missed"), {
      target: { value: "manual-model" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    // Nothing was found, so the way to name a model stays open.
    expect(
      screen.getByLabelText("Add a model the search missed"),
    ).toBeInTheDocument();
  });

  it("says a missing CLI rather than claiming a path it does not have", async () => {
    mocks.listPlatforms.mockResolvedValue(detection);
    openAddProfile();
    fireEvent.change(screen.getByLabelText("Platform"), {
      target: { value: "claude" },
    });

    const note = await screen.findByText(/Found 1 model for Claude/i);
    expect(note.textContent).toContain("the CLI is not on this PATH");
    expect(note.textContent).not.toContain("at claude");
  });

  it("says why when the platform was not found, keeping what was added", async () => {
    mocks.listPlatforms.mockResolvedValue({ platforms: [] });
    openAddProfile();

    const note = await screen.findByText(
      /The engine found no Hermes installation on this machine\./,
    );
    expect(note).not.toHaveAttribute("role", "alert");
  });

  it("sends the chosen effort with the role it belongs to", async () => {
    mocks.listPlatforms.mockResolvedValue(detection);
    mocks.createProfile.mockResolvedValue(profile);
    openAddProfile();

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Detected Hermes" },
    });
    await waitFor(() =>
      expect(
        screen.getByText("Reading 2 models this machine can run, below."),
      ).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Worker model effort"), {
      target: { value: "xhigh" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));

    await waitFor(() => expect(mocks.createProfile).toHaveBeenCalledOnce());
    // The same model can run harder as a worker than as anything else.
    expect(mocks.createProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        role_efforts: {
          worker: "xhigh",
          orchestrator: null,
          reviewer: null,
        },
        models: expect.arrayContaining([
          { id: "deepseek-v4.1-flash:1017", effort: null, provider: null },
          { id: "glm-5.3-flash", effort: null, provider: "ollama.com" },
        ]),
      }),
    );
  });

  it("offers every model the machine can run when editing a thin profile", async () => {
    mocks.listPlatforms.mockResolvedValue(detection);
    mocks.createProfile.mockResolvedValue(profile);
    render(<SettingsDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Local Hermes" }));

    // The profile stores one model; the picker still lists what the CLI knows,
    // because both profiles of a platform run against the same CLI.
    await waitFor(() => expect(mocks.listPlatforms).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: /Worker model/ }));
    expect(
      screen.getByRole("option", { name: /Deepseek v4.1 flash/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /Gpt 5.4 mini/ }),
    ).toBeInTheDocument();
  });

  it("adds a model the profile did not hold when a role picks it", async () => {
    mocks.listPlatforms.mockResolvedValue(detection);
    mocks.updateProfile = vi.fn().mockResolvedValue(profile);
    render(<SettingsDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Local Hermes" }));
    await waitFor(() => expect(mocks.listPlatforms).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole("button", { name: /Worker model/ }));
    fireEvent.click(
      screen.getByRole("option", { name: /Deepseek v4.1 flash/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));

    await waitFor(() =>
      expect(boardValue.updateProfile).toHaveBeenCalledOnce(),
    );
    expect(boardValue.updateProfile.mock.calls[0]![1].models).toEqual([
      { id: "gpt-5.4-mini", effort: null, provider: null },
      { id: "deepseek-v4.1-flash:1017", effort: null, provider: null },
    ]);
  });

  it("offers a free text box for a role model until a model exists", () => {
    openAddProfile();

    expect(screen.getByLabelText("Worker model").tagName).toBe("INPUT");

    fireEvent.change(screen.getByLabelText("Add a model the search missed"), {
      target: { value: "gpt-5.4-mini" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: /Worker model/ }));
    expect(
      screen.getByRole("option", { name: /Gpt 5.4 mini/ }),
    ).toBeInTheDocument();
  });
});
