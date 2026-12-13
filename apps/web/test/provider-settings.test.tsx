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
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
}));

let boardValue: {
  profiles: ProviderProfileSummary[];
  createProfile: typeof mocks.createProfile;
  updateProfile: typeof mocks.updateProfile;
  deleteProfile: typeof mocks.deleteProfile;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

import { ApiError } from "../src/lib/api";
import { SettingsDialog } from "../src/components/settings";

const profile: ProviderProfileSummary = {
  id: "pp_hermes",
  platform: "hermes",
  name: "Local Hermes",
  models: [
    { id: "gpt-5.4-mini", effort: null, provider: null },
    { id: "gpt-5.4", effort: null, provider: null },
  ],
  capabilities: {},
  role_defaults: {
    worker: "gpt-5.4-mini",
    orchestrator: null,
    reviewer: null,
  },
  role_efforts: { worker: null, orchestrator: null, reviewer: null },
  effort: null,
  tool_permissions: {
    allowed_tools: ["read"],
    denied_tools: ["delete"],
    filesystem_scope: "workspace",
    network_access: false,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  boardValue = {
    profiles: [],
    createProfile: mocks.createProfile,
    updateProfile: mocks.updateProfile,
    deleteProfile: mocks.deleteProfile,
  };
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** The models a person adds by name when the machine's own list misses one. */
function addModel(id: string): void {
  fireEvent.change(screen.getByLabelText("Add a model the search missed"), {
    target: { value: id },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
}

describe("SettingsDialog", () => {
  it("names the next action when no profile exists", () => {
    render(<SettingsDialog onClose={vi.fn()} />);

    expect(screen.getByText("No provider profiles yet")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Add a provider profile so a task can resolve an executor and run.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add profile" }),
    ).toBeInTheDocument();
  });

  it("lists each profile with platform, model count and worker model", () => {
    boardValue.profiles = [profile];
    render(<SettingsDialog onClose={vi.fn()} />);

    const row = screen.getByRole("listitem");
    expect(within(row).getByText("Local Hermes")).toBeInTheDocument();
    expect(within(row).getByText("Hermes")).toBeInTheDocument();
    expect(within(row).getByText("2 models")).toBeInTheDocument();
    expect(
      within(row).getByText("Worker model: gpt-5.4-mini"),
    ).toBeInTheDocument();
  });

  it("submits the whole profile payload once", async () => {
    mocks.createProfile.mockResolvedValue(profile);
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));
    fireEvent.change(screen.getByLabelText("Platform"), {
      target: { value: "hermes" },
    });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Local Hermes" },
    });
    addModel("gpt-5.4-mini");
    addModel("gpt-5.4");
    fireEvent.click(screen.getByRole("button", { name: /Worker model/ }));
    fireEvent.click(screen.getByRole("option", { name: /Gpt 5.4 mini/ }));
    fireEvent.change(screen.getByLabelText("Filesystem scope"), {
      target: { value: "read_only" },
    });
    fireEvent.click(screen.getByLabelText("Allow network access"));
    fireEvent.change(
      screen.getByLabelText("Allowed tools (comma or line separated)"),
      { target: { value: "read, write" } },
    );
    fireEvent.change(
      screen.getByLabelText("Denied tools (comma or line separated)"),
      { target: { value: "delete" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));

    await waitFor(() =>
      expect(mocks.createProfile).toHaveBeenCalledWith({
        platform: "hermes",
        name: "Local Hermes",
        models: [
          { id: "gpt-5.4-mini", effort: null, provider: null },
          { id: "gpt-5.4", effort: null, provider: null },
        ],
        role_defaults: {
          worker: "gpt-5.4-mini",
          orchestrator: null,
          reviewer: null,
        },
        role_efforts: {
          worker: null,
          orchestrator: null,
          reviewer: null,
        },
        tool_permissions: {
          allowed_tools: ["read", "write"],
          denied_tools: ["delete"],
          filesystem_scope: "read_only",
          network_access: true,
        },
        effort: null,
      }),
    );
    expect(mocks.createProfile).toHaveBeenCalledOnce();
  });

  it("keeps one entry when the same model is added twice", async () => {
    mocks.createProfile.mockResolvedValue(profile);
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Local Hermes" },
    });
    addModel("gpt-5.4-mini");
    addModel("gpt-5.4-mini");

    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));

    await waitFor(() => expect(mocks.createProfile).toHaveBeenCalledOnce());
    expect(mocks.createProfile.mock.calls[0]![0].models).toHaveLength(1);
  });

  it("reports the engine's refusal verbatim and stays open", async () => {
    mocks.createProfile.mockRejectedValue(
      new ApiError(
        409,
        "PROFILE_NAME_TAKEN",
        "A profile named Local Hermes already exists.",
        {
          issues: [{ path: ["name"], message: "must be unique per platform" }],
        },
      ),
    );
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Local Hermes" },
    });
    addModel("gpt-5.4-mini");
    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));

    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("A profile named Local Hermes already exists."),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("name: must be unique per platform"),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("opens the edit form filled in and patches without a platform", async () => {
    boardValue.profiles = [profile];
    mocks.updateProfile.mockResolvedValue({
      ...profile,
      name: "Local Hermes 2",
    });
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit Local Hermes" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Local Hermes");
    expect(
      screen.getByRole("button", { name: /Worker model/ }),
    ).toHaveTextContent("Gpt 5.4 mini");
    expect(
      screen.getByRole("button", { name: /Worker model/ }),
    ).toHaveTextContent("Gpt 5.4 mini");
    expect(screen.queryByLabelText("Platform")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Local Hermes 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));

    await waitFor(() =>
      expect(mocks.updateProfile).toHaveBeenCalledWith("pp_hermes", {
        name: "Local Hermes 2",
        models: [
          { id: "gpt-5.4-mini", effort: null, provider: null },
          { id: "gpt-5.4", effort: null, provider: null },
        ],
        role_defaults: {
          worker: "gpt-5.4-mini",
          orchestrator: null,
          reviewer: null,
        },
        role_efforts: {
          worker: null,
          orchestrator: null,
          reviewer: null,
        },
        tool_permissions: {
          allowed_tools: ["read"],
          denied_tools: ["delete"],
          filesystem_scope: "workspace",
          network_access: false,
        },
        effort: null,
      }),
    );
  });

  it("shows the in-use counts instead of closing after PROFILE_IN_USE", async () => {
    boardValue.profiles = [profile];
    mocks.deleteProfile.mockRejectedValue(
      new ApiError(409, "PROFILE_IN_USE", "The profile is in use.", {
        board_count: 1,
        stage_count: 2,
        node_count: 3,
      }),
    );
    render(<SettingsDialog onClose={vi.fn()} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Delete Local Hermes" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete profile" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("“Local Hermes” is still in use");
    expect(alert).toHaveTextContent("1 board");
    expect(alert).toHaveTextContent("2 stages");
    expect(alert).toHaveTextContent("3 tasks");
    expect(mocks.deleteProfile).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Keep profile" }),
    ).toBeInTheDocument();
  });
});
