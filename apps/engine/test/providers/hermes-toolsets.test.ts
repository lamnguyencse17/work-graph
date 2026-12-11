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
