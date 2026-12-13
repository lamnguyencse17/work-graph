import { describe, expect, it } from "vitest";
import { resolveToolGrant } from "../../src/providers/shared/tools";

function grant(
  overrides: Partial<Parameters<typeof resolveToolGrant>[0]> = {},
) {
  return resolveToolGrant({
    allowedTools: ["Read", "Grep", "Write", "WebFetch"],
    deniedTools: [],
    filesystemScope: "workspace",
    networkAccess: true,
    unattendedApprovals: false,
    dialogApprovals: false,
    ...overrides,
  });
}

describe("resolveToolGrant with no allowed tools listed", () => {
  it("grants the tools a workspace profile permits instead of nothing", () => {
    // The form starts with an empty list; reading that as "grant nothing" made every
    // profile it created fail its first run with invalid_provider_configuration.
    const result = grant({
      allowedTools: [],
      filesystemScope: "workspace",
      networkAccess: false,
      unattendedApprovals: false,
    });

    expect(result.granted).toContain("Read");
    expect(result.granted).toContain("Write");
    expect(result.granted).not.toContain("WebFetch");
    expect(result.granted).not.toContain("Bash");
    expect(result.granted).not.toContain("Task");
  });

  it("keeps writes out of a read-only profile", () => {
    const result = grant({
      allowedTools: [],
      filesystemScope: "read_only",
      networkAccess: false,
      unattendedApprovals: false,
    });

    expect(result.granted).toContain("Read");
    expect(result.granted).not.toContain("Write");
  });

  it("still honours a denial against the derived set", () => {
    const result = grant({
      allowedTools: [],
      deniedTools: ["Grep"],
      filesystemScope: "workspace",
      networkAccess: false,
      unattendedApprovals: false,
    });

    expect(result.granted).toContain("Read");
    expect(result.granted).not.toContain("Grep");
  });
});

describe("resolveToolGrant", () => {
  it("grants a workspace-scoped read and write profile as written", () => {
    expect(grant().granted).toEqual(["Read", "Grep", "Write", "WebFetch"]);
  });

  it("withholds writes from a read-only profile and says why", () => {
    const result = grant({ filesystemScope: "read_only" });

    expect(result.granted).toEqual(["Read", "Grep", "WebFetch"]);
    expect(result.denied).toContain("Write");
    expect(result.withheld).toContainEqual({
      tool: "Write",
      reason: "the profile's filesystem scope is read_only",
    });
  });

  it("withholds reads as well when the profile grants no filesystem", () => {
    const result = grant({ filesystemScope: "none" });

    expect(result.granted).toEqual(["WebFetch"]);
    expect(result.denied).toEqual(
      expect.arrayContaining(["Read", "Grep", "Write"]),
    );
  });

  it("withholds network tools when the profile grants no network", () => {
    const result = grant({ networkAccess: false });

    expect(result.granted).not.toContain("WebFetch");
    expect(result.withheld).toContainEqual({
      tool: "WebFetch",
      reason: "the profile grants no network access",
    });
  });

  it("withholds a command tool unless the run has an approval path", () => {
    const withoutApproval = grant({ allowedTools: ["Read", "Bash"] });
    const withApproval = grant({
      allowedTools: ["Read", "Bash"],
      unattendedApprovals: true,
    });

    // One shell command can read a key file or write outside the workspace, so
    // the grant is an approval decision rather than a capability one.
    expect(withoutApproval.granted).toEqual(["Read"]);
    expect(withoutApproval.denied).toContain("Bash");
    expect(withApproval.granted).toEqual(["Read", "Bash"]);
  });

  it("keeps an explicit denial denied whatever the scope allows", () => {
    const result = grant({ deniedTools: ["Write"] });

    expect(result.granted).not.toContain("Write");
    expect(result.withheld).toContainEqual({
      tool: "Write",
      reason: "the profile denies this tool",
    });
  });
});

describe("resolveToolGrant with parameterised specs", () => {
  it("reads a parameterised grant by its tool, not its text", () => {
    const result = grant({
      allowedTools: ["Read(/repo/**)", "Write(/repo/out/**)"],
      filesystemScope: "read_only",
    });

    // `Write(/repo/out/**)` is a write whatever its parameter says, so the scope
    // withholds it; matching the whole spec against a bare name would grant it.
    expect(result.granted).toEqual(["Read(/repo/**)"]);
    expect(result.withheld).toEqual([
      {
        tool: "Write(/repo/out/**)",
        reason: "the profile's filesystem scope is read_only",
      },
    ]);
  });

  it("withholds a parameterised command grant when there is no approval path", () => {
    const result = grant({
      allowedTools: ["Bash(git status:*)"],
      unattendedApprovals: false,
    });

    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.tool).toBe("Bash(git status:*)");
  });

  it("withholds a parameterised network grant when the profile has no network", () => {
    const result = grant({
      allowedTools: ["WebFetch(domain:example.com)"],
      networkAccess: false,
    });

    expect(result.granted).toEqual([]);
  });

  it("applies a bare denial to every parameterised form of that tool", () => {
    const result = grant({
      allowedTools: ["Bash", "Bash(git push:*)"],
      deniedTools: ["Bash"],
      unattendedApprovals: true,
    });

    expect(result.granted).toEqual([]);
    expect(result.denied).toEqual(
      expect.arrayContaining(["Bash", "Bash(git push:*)"]),
    );
  });

  it("withholds everything for a scope it does not recognise", () => {
    const result = grant({
      allowedTools: ["Read"],
      // A scope added to the contract before this switch learns it.
      filesystemScope: "network_only" as Parameters<
        typeof resolveToolGrant
      >[0]["filesystemScope"],
    });

    expect(result.granted).toEqual([]);
    expect(result.withheld).toEqual([
      {
        tool: "Read",
        reason: "the profile's filesystem scope is not recognised",
      },
    ]);
  });
});

describe("resolveToolGrant default decisions", () => {
  it("withholds an MCP tool from a read-only profile", () => {
    const result = grant({
      allowedTools: ["mcp__filesystem__write_file"],
      filesystemScope: "read_only",
    });

    // The class cannot know what the server does, so it is treated as a write.
    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.reason).toBe(
      "the profile's filesystem scope is read_only",
    );
  });

  it("withholds an MCP tool when the profile has no network", () => {
    const result = grant({
      allowedTools: ["mcp__fetch__get"],
      networkAccess: false,
    });

    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.reason).toBe(
      "the profile grants no network access",
    );
  });

  it("withholds a subagent tool from a read-only profile", () => {
    const result = grant({
      allowedTools: ["Task", "Skill"],
      filesystemScope: "read_only",
      networkAccess: false,
      unattendedApprovals: true,
    });

    // Approvals cover who decides; they do not widen what the child can reach.
    // A subagent holds a shell, so a read-only profile cannot grant it.
    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.reason).toBe(
      "the profile's filesystem scope is read_only",
    );
  });

  it("withholds a subagent tool when the profile has no network", () => {
    const result = grant({
      allowedTools: ["Agent"],
      networkAccess: false,
      unattendedApprovals: true,
    });

    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.reason).toBe(
      "the profile grants no network access",
    );
  });

  it("keeps a tool that reaches neither files nor the network", () => {
    const result = grant({
      allowedTools: ["TodoWrite", "ExitPlanMode"],
      filesystemScope: "read_only",
      networkAccess: false,
      unattendedApprovals: false,
    });

    // A restricted profile must not lose the task list to the unknown-name rule.
    expect(result.granted).toEqual(["TodoWrite", "ExitPlanMode"]);
  });

  it("withholds a subagent tool when there is no approval path", () => {
    const result = grant({
      allowedTools: ["Task"],
      unattendedApprovals: false,
    });

    // A subagent can run a command one hop down, so it needs the approval path.
    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.reason).toContain("requires approval");
  });

  it("withholds a spawn tool when the profile has no network, even with approvals", () => {
    const result = grant({
      allowedTools: ["Skill"],
      filesystemScope: "workspace",
      networkAccess: false,
      unattendedApprovals: true,
    });

    // The spawn row states its reach once: a child reaches the files and the
    // network both, so the network guard refuses it on its own ground too.
    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.reason).toBe(
      "the profile grants no network access",
    );
  });

  it("grants a spawn tool when the profile allows everything it reaches", () => {
    const result = grant({
      allowedTools: ["Task"],
      filesystemScope: "workspace",
      networkAccess: true,
      unattendedApprovals: true,
    });

    // Files, network, and an approval path: the three fields the row names, all
    // satisfied by the profile rather than by three separate membership lists.
    expect(result.granted).toEqual(["Task"]);
  });

  it("withholds a tool the classes do not know when the profile restricts anything", () => {
    const result = grant({
      allowedTools: ["Frobnicate"],
      networkAccess: false,
    });

    expect(result.granted).toEqual([]);
    expect(result.withheld[0]?.reason).toBe(
      "the profile's scope does not classify this tool",
    );
  });

  it("keeps an unknown tool for a profile that restricts nothing", () => {
    const result = grant({
      allowedTools: ["Frobnicate"],
      filesystemScope: "workspace",
      networkAccess: true,
      unattendedApprovals: true,
    });

    expect(result.granted).toEqual(["Frobnicate"]);
  });

  it("classifies a name case-insensitively", () => {
    const result = grant({
      allowedTools: ["bash", "read"],
      filesystemScope: "read_only",
      unattendedApprovals: false,
    });

    // `read` is a read: read_only allows it. What this proves is that the
    // lowercase `bash` was classified as Bash rather than granted as unknown.
    expect(result.granted).toEqual(["read"]);
    expect(result.denied).toContain("bash");
  });

  it("does not widen a parameterised denial to its siblings", () => {
    const result = grant({
      allowedTools: ["Bash(git push:*)", "Bash(git status:*)"],
      deniedTools: ["Bash(git push:*)"],
      unattendedApprovals: true,
    });

    expect(result.granted).toEqual(["Bash(git status:*)"]);
    expect(result.denied).toContain("Bash(git push:*)");
  });
});

describe("resolveToolGrant with a dialog-capable adapter", () => {
  it("sends an approval tool to the ask set instead of withholding it", () => {
    // The ask is the decision: the tool reaches neither flag, the child asks about
    // the command, and the human answers. Denying it would refuse the capability
    // outright rather than the command.
    const result = grant({
      allowedTools: ["Read", "Bash"],
      dialogApprovals: true,
    });

    expect(result.granted).toEqual(["Read"]);
    expect(result.ask).toEqual(["Bash"]);
    expect(result.denied).not.toContain("Bash");
    expect(result.withheld).toEqual([]);
  });

  it("withholds an approval tool when no human can answer an ask", () => {
    const result = grant({ allowedTools: ["Read", "Bash"] });

    expect(result.ask).toEqual([]);
    expect(result.denied).toContain("Bash");
  });

  it("keeps an explicit denial ahead of the ask set", () => {
    const result = grant({
      allowedTools: ["Bash"],
      deniedTools: ["Bash"],
      dialogApprovals: true,
    });

    expect(result.ask).toEqual([]);
    expect(result.denied).toContain("Bash");
  });
});

describe("resolveToolGrant with a lane", () => {
  const LANE_TOOLS = {
    browser: ["WebFetch", "WebSearch"],
    skills: ["Skill"],
  };

  it("grants browser access a lane allows where the profile withheld the network", () => {
    const result = grant({
      allowedTools: ["Read"],
      networkAccess: false,
      lane: { browser: true, skills: null },
      laneTools: LANE_TOOLS,
    });

    expect(result.granted).toContain("WebFetch");
    expect(result.withheld).toEqual([]);
    expect(result.denied).not.toContain("WebFetch");
  });

  it("withholds browser access a lane refuses where the profile granted the network", () => {
    const result = grant({
      allowedTools: ["Read", "WebFetch", "WebSearch"],
      lane: { browser: false, skills: null },
      laneTools: LANE_TOOLS,
    });

    expect(result.granted).toEqual(["Read"]);
    expect(result.denied).toEqual(
      expect.arrayContaining(["WebFetch", "WebSearch"]),
    );
    expect(result.withheld).toEqual(
      expect.arrayContaining([
        { tool: "WebFetch", reason: "the lane withholds browser access" },
      ]),
    );
  });

  it("grants the skill tool a lane allows without an approval path", () => {
    // `Skill` is spawn-classed because a skill hands control to instructions that
    // can use the tools the child already has. A lane that grants skills is the
    // operator's explicit decision, so the approval requirement is satisfied by it.
    const result = grant({
      allowedTools: ["Read", "Skill"],
      unattendedApprovals: false,
      lane: { browser: null, skills: true },
      laneTools: LANE_TOOLS,
    });

    expect(result.granted).toContain("Skill");
    expect(result.withheld).toEqual([]);
    expect(result.denied).not.toContain("Skill");
  });

  it("withholds the skill tool a lane refuses where the profile granted it", () => {
    const result = grant({
      allowedTools: ["Read", "Skill"],
      unattendedApprovals: true,
      lane: { browser: null, skills: false },
      laneTools: LANE_TOOLS,
    });

    expect(result.granted).toEqual(["Read"]);
    expect(result.withheld).toEqual([
      { tool: "Skill", reason: "the lane withholds skills" },
    ]);
  });

  it("does not buy filesystem scope for a lane-granted skill tool", () => {
    // A skill reads instruction files on this machine; a profile with no
    // filesystem access still refuses that, and a lane cannot widen it.
    const result = grant({
      allowedTools: ["Read", "Skill"],
      filesystemScope: "none",
      lane: { browser: null, skills: true },
      laneTools: LANE_TOOLS,
    });

    expect(result.granted).not.toContain("Skill");
    expect(result.granted).not.toContain("Read");
  });

  it("does not overrule the profile's own denial of a lane-granted tool", () => {
    const result = grant({
      allowedTools: ["Read"],
      deniedTools: ["WebFetch"],
      networkAccess: false,
      lane: { browser: true, skills: null },
      laneTools: LANE_TOOLS,
    });

    expect(result.granted).not.toContain("WebFetch");
    expect(result.denied).toContain("WebFetch");
  });

  it("keeps the profile's answer when the lane inherits both", () => {
    const result = grant({
      allowedTools: ["Read", "WebFetch"],
      lane: { browser: null, skills: null },
      laneTools: LANE_TOOLS,
    });

    expect(result.granted).toEqual(["Read", "WebFetch"]);
    expect(result.withheld).toEqual([]);
  });
});
