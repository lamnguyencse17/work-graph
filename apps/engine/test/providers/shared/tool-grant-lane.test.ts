import { describe, expect, it } from "vitest";
import {
  resolveToolGrant,
  type ToolGrantInput,
} from "../../../src/providers/shared/tools";

/**
 * The lane is the second place a tool decision is made, and the only one that can
 * hand a child something the profile's own defaults withheld. That makes three
 * questions worth asking every time: does a lane grant what it says, does a lane
 * refusal take it back, and can a lane ever overrule the profile.
 *
 * Constant names, not generated ones: the lane's own tool vocabulary differs per
 * adapter (`browser_exec` on Hermes, `WebFetch` on Claude), and the point here is
 * the decision, not the spelling.
 */

const BROWSER_TOOLS = ["browser_exec", "browser_dialog"];
const SKILL_TOOLS = ["skills_list", "skill_view"];

function input(overrides: Partial<ToolGrantInput> = {}): ToolGrantInput {
  return {
    allowedTools: [],
    deniedTools: [],
    filesystemScope: "workspace",
    networkAccess: true,
    unattendedApprovals: true,
    dialogApprovals: false,
    lane: { browser: null, skills: null },
    laneTools: { browser: BROWSER_TOOLS, skills: SKILL_TOOLS },
    ...overrides,
  };
}

describe("a lane that grants browser access", () => {
  it("grants the browser tools the profile's defaults withheld", () => {
    // Browser tools are `explicitOnly`, so the derived default never includes them;
    // a lane that says yes is the sanctioned way to reach them.
    const withoutLane = resolveToolGrant(input());
    expect(withoutLane.granted).not.toContain("browser_exec");

    const withLane = resolveToolGrant(
      input({ lane: { browser: true, skills: null } }),
    );
    expect(withLane.granted).toEqual(expect.arrayContaining(BROWSER_TOOLS));
  });

  it("stops explaining a tool as withheld once it is granted", () => {
    // A tool that is both granted and explained as withheld is a brief that
    // contradicts the child's argv.
    const grant = resolveToolGrant(
      input({ lane: { browser: true, skills: null } }),
    );

    for (const tool of BROWSER_TOOLS) {
      expect(grant.withheld.map((entry) => entry.tool)).not.toContain(tool);
      expect(grant.denied).not.toContain(tool);
    }
  });

  it("cannot overrule the profile's own denial", () => {
    // The one thing a lane may not do: a denial is a fact about a tool, not a
    // default a column can widen.
    const grant = resolveToolGrant(
      input({
        deniedTools: ["browser_exec"],
        lane: { browser: true, skills: null },
      }),
    );

    expect(grant.granted).not.toContain("browser_exec");
    expect(grant.denied).toContain("browser_exec");
  });

  it("cannot buy filesystem scope a skill needs", () => {
    // Skill tools read instruction files on this machine, so a profile with no
    // filesystem access still refuses them, lane or no lane.
    const grant = resolveToolGrant(
      input({
        filesystemScope: "none",
        lane: { browser: null, skills: true },
      }),
    );

    expect(grant.granted).not.toContain("skill_view");
  });
});

describe("a lane that withholds access", () => {
  it("takes back browser tools the profile granted", () => {
    const grant = resolveToolGrant(
      input({
        allowedTools: [...BROWSER_TOOLS],
        lane: { browser: false, skills: null },
      }),
    );

    for (const tool of BROWSER_TOOLS) {
      expect(grant.granted).not.toContain(tool);
      expect(grant.withheld.map((entry) => entry.tool)).toContain(tool);
      expect(
        grant.withheld.find((entry) => entry.tool === tool)?.reason,
        "the brief has to say why the lane took it away",
      ).toBe("the lane withholds browser access");
    }
  });

  it("takes back skills by name, and leaves other grants alone", () => {
    const grant = resolveToolGrant(
      input({
        allowedTools: [...SKILL_TOOLS, "Read"],
        lane: { browser: null, skills: false },
      }),
    );

    expect(grant.granted).toContain("Read");
    for (const tool of SKILL_TOOLS) {
      expect(grant.granted).not.toContain(tool);
      expect(grant.withheld.find((entry) => entry.tool === tool)?.reason).toBe(
        "the lane withholds skills",
      );
    }
  });

  it("inherits the profile when the lane says nothing", () => {
    // `null` is inheritance, not refusal: a column that never configured the
    // capability must not silently strip it.
    const grant = resolveToolGrant(
      input({
        allowedTools: [...BROWSER_TOOLS],
        lane: { browser: null, skills: null },
      }),
    );

    expect(grant.granted).toEqual(expect.arrayContaining(BROWSER_TOOLS));
  });
});
