import type { ProviderProfile } from "@work-graph/contracts";
import { toolClass, type ToolGrant } from "../shared/tools";

/**
 * What `--toolsets` may be, given the profile the run names.
 *
 * Decision B in the backlog: a profile's tool permissions previously did not reach the
 * CLI at all — the operator's environment chose the toolsets, and the profile only shaped
 * the brief. That is a gap the capability matrix cannot be honest about, because the child
 * was offered tools its profile never granted.
 *
 * A Hermes toolset is a group: `file` carries reads *and* writes, so a profile that grants
 * only `Read` cannot be expressed exactly. The rule is the narrowest argv that still
 * carries the grant — include the group, and report in `widened` what the group reaches
 * beyond the profile. Refusing instead would make every restricted profile unrunnable on
 * Hermes, and the brief already withholds what the profile denied; what is never allowed
 * is a grant whose groups the engine was not started with, which `stranded` refuses.
 */

/** The tool classes each Hermes toolset carries, read from the one table in shared/tools. */
const TOOLSET_CLASSES: readonly (readonly [string, readonly string[]])[] = [
  ["file", ["read", "write"]],
  ["web", ["network"]],
  ["browser", ["browser"]],
  ["skills", ["skill"]],
  ["terminal", ["approval"]],
  ["delegation", ["spawn"]],
  ["todo", ["planning"]],
];

export interface ToolsetExpression {
  /** Toolsets the profile's grant supports, in the ceiling's own order. */
  readonly toolsets: readonly string[];
  /** Toolsets the profile supports that the operator's configuration does not offer. */
  readonly blocked: readonly string[];
  /**
   * Granted tools the chosen toolsets cannot carry: the profile says the child may call
   * them and argv gives it no tool that could. The brief would promise what the CLI does
   * not offer, so a run with any of these is refused.
   */
  readonly stranded: readonly string[];
  /** Classes a chosen toolset carries that the profile did not grant. */
  readonly widened: readonly string[];
  /** Granted tools that carry no toolset at all (MCP tools, unclassified names). */
  readonly uncovered: readonly string[];
}

/** The classes a missing toolset actually withholds; planning reaches nothing. */
const REACHING: ReadonlySet<string> = new Set([
  "read",
  "write",
  "network",
  "browser",
  "skill",
  "approval",
  "spawn",
]);

function classesOf(granted: readonly string[]): Set<string> {
  const classes = new Set<string>();
  for (const tool of granted) {
    const name = toolClass(tool);
    if (name !== null) classes.add(name);
  }
  return classes;
}

/**
 * `ceiling` is the operator's configured toolsets: the profile narrows inside it, never
 * past it. Order follows the ceiling so the argv is stable for the same inputs.
 */
export function expressToolsets(
  grant: ToolGrant,
  ceiling: readonly string[],
): ToolsetExpression {
  const classes = classesOf(grant.granted);
  // The toolsets the grant needs: any group that carries a class the profile granted.
  // A group is a superset of what it carries, so this is the narrowest argv a provider
  // with group-level tools can be given — and `widened` says where it is wider.
  const needed = TOOLSET_CLASSES.filter(([, carried]) =>
    carried.some((name) => classes.has(name)),
  ).map(([toolset]) => toolset);
  const toolsets = ceiling.filter((name) => needed.includes(name));

  const servedClasses = new Set<string>();
  const widened = new Set<string>();
  for (const name of toolsets) {
    for (const [toolset, carried] of TOOLSET_CLASSES) {
      if (toolset !== name) continue;
      for (const entry of carried) {
        servedClasses.add(entry);
        if (!classes.has(entry)) widened.add(entry);
      }
    }
  }

  // A granted tool whose class no chosen toolset carries cannot be called, whatever the
  // brief says. A toolset missing from the ceiling is the reason, and naming it is the
  // only way the refusal can be acted on.
  const stranded = grant.granted.filter((tool) => {
    const name = toolClass(tool);
    if (name === null || servedClasses.has(name) || !carriedByAToolset(name)) {
      return false;
    }
    // Planning tools reach nothing: a ceiling without `todo` costs the child its
    // scratch list, not a capability the profile granted, so it is not a reason to
    // refuse a run.
    return REACHING.has(name);
  });
  // A needed toolset outside the ceiling only matters when it carries something that
  // reaches: a missing `todo` costs the scratch list, not a granted capability.
  const blocked = needed.filter(
    (name) =>
      !ceiling.includes(name) &&
      TOOLSET_CLASSES.some(
        ([toolset, carried]) =>
          toolset === name && carried.some((entry) => REACHING.has(entry)),
      ),
  );

  return {
    toolsets,
    blocked,
    stranded,
    widened: [...widened],
    uncovered: uncoveredTools(grant.granted),
  };
}

/** True when some toolset in the table carries this class at all. */
function carriedByAToolset(name: string): boolean {
  return TOOLSET_CLASSES.some(([, needed]) => needed.includes(name));
}

/** Granted tools whose class no toolset carries: MCP tools and unknown names. */
function uncoveredTools(granted: readonly string[]): readonly string[] {
  const covered = new Set(TOOLSET_CLASSES.flatMap(([, needed]) => needed));
  return granted.filter((tool) => {
    const name = toolClass(tool);
    return name === null || !covered.has(name);
  });
}

/** The reason a run will not start, when the profile asks for more than the CLI can be told. */
export function toolsetRefusal(
  expression: ToolsetExpression,
  profile: ProviderProfile,
): string | null {
  if (expression.toolsets.length === 0) {
    return `Profile ${profile.name} grants no tool class that a Hermes toolset can carry, and Hermes cannot be run without one.`;
  }
  if (expression.blocked.length > 0) {
    // The profile wants a group this engine was not started with. Narrowing silently
    // would run a child whose brief promises what argv withholds.
    return `Profile ${profile.name} needs the Hermes toolset${expression.blocked.length > 1 ? "s" : ""} ${expression.blocked.join(
      ", ",
    )}, which this engine was not started with.`;
  }
  if (expression.stranded.length > 0) {
    return `Profile ${profile.name} grants ${expression.stranded.join(
      ", ",
    )}, and no Hermes toolset carries ${expression.stranded.length > 1 ? "them" : "it"} without also granting what the profile withholds.`;
  }
  return null;
}

export type { ToolGrant };
