import { describe, expect, it } from "vitest";
import { hermesToolGrant } from "../../src/providers/hermes/grant";
import {
  expressToolsets,
  toolsetRefusal,
} from "../../src/providers/hermes/toolsets";

const permissions = (overrides: Record<string, unknown> = {}) => ({
  allowed_tools: [] as string[],
  denied_tools: [] as string[],
  filesystem_scope: "workspace" as const,
  network_access: false,
  ...overrides,
});

const profileNamed = (name: string) => ({ name }) as never;

const CEILING = ["file", "web", "terminal", "delegation", "todo"];

const express = (
  overrides: Record<string, unknown> = {},
  ceiling: string[] = CEILING,
) => expressToolsets(hermesToolGrant(permissions(overrides) as never), ceiling);

const LANE_CEILING = [
  "file",
  "web",
  "browser",
  "skills",
  "terminal",
  "delegation",
  "todo",
];

const expressLane = (
  lane: { browser: boolean | null; skills: boolean | null },
  overrides: Record<string, unknown> = {},
  ceiling: string[] = LANE_CEILING,
) =>
  expressToolsets(
    hermesToolGrant(permissions(overrides) as never, lane),
    ceiling,
  );

describe("expressToolsets", () => {
  it("gives a workspace profile that grants no network the file and todo toolsets", () => {
    // The ordinary profile: the form starts with no tool list, scope workspace, no
    // network. It may read and write, so `file` is exactly its grant, and the planning
    // tools reach nothing at all.
    const expression = express();

    expect(expression.toolsets).toEqual(["file", "todo"]);
    expect(expression.widened).toEqual([]);
    expect(expression.blocked).toEqual([]);
    expect(toolsetRefusal(expression, profileNamed("Builder"))).toBeNull();
  });

  it("gives a profile that names only Read the file toolset, and says it is wider", () => {
    // The common restricted profile. Hermes groups reads and writes into one toolset, so
    // the narrowest argv is `file`; `widened` is what the adapter must not pretend away —
    // the brief still withholds Write, because the profile did.
    const expression = express({ allowed_tools: ["Read"] });

    expect(expression.toolsets).toEqual(["file"]);
    expect(expression.widened).toEqual(["write"]);
    expect(expression.stranded).toEqual([]);
    expect(toolsetRefusal(expression, profileNamed("Reader"))).toBeNull();
  });

  it("follows an explicit allow list instead of the scope's default", () => {
    // An explicit grant is the only way a command tool reaches argv, so a profile that
    // names `Bash` and nothing else gets the terminal toolset alone.
    const expression = express({ allowed_tools: ["Bash"] });

    expect(expression.toolsets).toEqual(["terminal"]);
  });

  it("refuses when the engine was not started with the toolset the profile needs", () => {
    // The profile wants the network; this engine was started with `file` only. Running
    // with `file` would leave the granted fetchers unreachable.
    const expression = express({ network_access: true }, ["file", "todo"]);

    expect(expression.blocked).toEqual(["web"]);
    expect(expression.stranded).toContain("WebFetch");
    expect(toolsetRefusal(expression, profileNamed("Fetcher"))).toBe(
      "Profile Fetcher needs the Hermes toolset web, which this engine was not started with.",
    );
  });

  it("does not refuse a run because the planning toolset is switched off", () => {
    // `todo` reaches nothing. A ceiling without it costs the child its scratch list,
    // which is not a reason to refuse work the profile granted.
    const expression = express({}, ["file"]);

    expect(expression.toolsets).toEqual(["file"]);
    expect(expression.stranded).toEqual([]);
    expect(toolsetRefusal(expression, profileNamed("Builder"))).toBeNull();
  });

  it("reports an MCP tool as a grant no toolset carries", () => {
    const expression = express({
      allowed_tools: ["mcp__github__create_issue", "Read"],
      network_access: true,
    });

    expect(expression.uncovered).toEqual(["mcp__github__create_issue"]);
    // Not stranded: no toolset ever carried it, so the brief is the only place it can
    // appear, and refusing every MCP grant would make the adapter unusable with one.
    expect(expression.stranded).toEqual([]);
  });

  it("refuses a grant no toolset can carry when nothing else is granted", () => {
    const expression = express({
      allowed_tools: ["mcp__github__create_issue"],
    });

    expect(expression.toolsets).toEqual([]);
    expect(toolsetRefusal(expression, profileNamed("Mcp"))).toContain(
      "grants no tool class that a Hermes toolset can carry",
    );
  });
});

describe("expressToolsets with a lane", () => {
  it("adds the browser toolset a lane grants where the profile has no network", () => {
    const expression = expressLane(
      { browser: true, skills: null },
      { allowed_tools: ["Read"], network_access: false },
    );

    expect(expression.toolsets).toContain("browser");
    expect(expression.blocked).toEqual([]);
    expect(toolsetRefusal(expression, profileNamed("Researcher"))).toBeNull();
  });

  it("refuses a lane browser grant the engine was not started with", () => {
    // The ceiling is what the operator configured. Narrowing silently would run a
    // child whose brief promises a browser it was never given.
    const expression = expressLane(
      { browser: true, skills: null },
      { allowed_tools: ["Read"], network_access: false },
      ["file", "todo"],
    );

    expect(expression.blocked).toContain("browser");
    expect(toolsetRefusal(expression, profileNamed("Researcher"))).toContain(
      "needs the Hermes toolset browser",
    );
  });

  it("adds the skills toolset a lane grants", () => {
    const expression = expressLane(
      { browser: null, skills: true },
      { allowed_tools: ["Read"], network_access: false },
    );

    expect(expression.toolsets).toContain("skills");
    expect(toolsetRefusal(expression, profileNamed("Writer"))).toBeNull();
  });

  it("drops the web toolset a lane refuses even with network on the profile", () => {
    const expression = expressLane(
      { browser: false, skills: null },
      { allowed_tools: [], network_access: true },
    );

    expect(expression.toolsets).not.toContain("web");
    expect(expression.toolsets).toContain("file");
  });
});
