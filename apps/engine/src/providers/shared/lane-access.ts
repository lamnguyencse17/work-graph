import type { Column } from "@work-graph/contracts";
import { toolClass, type LaneToolAccess } from "./tools";

/**
 * The column's own answer on browser and skill access, in the shape the grant
 * resolver reads. A run with no lane (an interstitial card) has no column, so it
 * inherits the profile the way it always did.
 */
export function laneToolAccess(column: Column | null): LaneToolAccess {
  const policy = column?.policy;
  return {
    browser: policy?.allow_browser ?? null,
    skills: laneSkillsGranted(column),
  };
}

/**
 * Selecting skills is itself the grant: a person who names skills on a lane has
 * asked for skill access, and leaving the switch at "inherit" should not make the
 * selection inert. Only an explicit `allow_skills: false` refuses.
 */
export function laneSkillsGranted(column: Column | null): boolean | null {
  const policy = column?.policy;
  if (policy === undefined || policy === null) return null;
  if (policy.allow_skills === false) return false;
  if (policy.allow_skills === true) return true;
  return policy.allowed_skills.length > 0 ? true : null;
}

/** The skills a lane named, in catalog order as the form wrote them. */
export function laneAllowedSkills(column: Column | null): readonly string[] {
  return column?.policy.allowed_skills ?? [];
}

/**
 * Whether this run can reach a page at all: any granted tool that opens the
 * network, which is the browser group on Hermes and either network tool on
 * Claude. The brief's page sentence is emitted only here — a run that cannot
 * open a browser should not be promised that a page opens for the person.
 */
export function grantedBrowserAccess(granted: readonly string[]): boolean {
  return granted.some((tool) => {
    const kind = toolClass(tool);
    return kind === "browser" || kind === "network";
  });
}

/**
 * Claude takes a permission rule per tool spec, so a bare `Skill` on a lane that
 * chose two would offer every installed skill. Naming them narrows the grant;
 * an empty selection leaves the bare tool, which is the lane's "all of them".
 */
export function narrowSkillToolSpecs(
  tools: readonly string[],
  skills: readonly string[],
): readonly string[] {
  if (skills.length === 0) return tools;
  return tools.flatMap((tool) =>
    tool === "Skill" ? skills.map((name) => `Skill(${name})`) : [tool],
  );
}
