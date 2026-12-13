import type { FilesystemScope } from "@work-graph/contracts";

/**
 * Scope, network access, and approvals translated into the two lists a provider
 * child actually enforces. A profile states intent; argv states what happens.
 */

/**
 * What one tool class can reach: `files` is how far it reaches the filesystem,
 * `network` whether it can leave the machine, `needsApproval` whether a grant is
 * a decision about the command rather than only about the capability.
 */
interface Reach {
  /**
   * The class name a provider adapter reads when it has to translate a grant into that
   * provider's own tool groups: Hermes takes toolsets, not tool names.
   */
  readonly name: ToolClass;
  readonly files: "write" | "read" | "none";
  readonly network: boolean;
  readonly needsApproval: boolean;
  /**
   * Never part of a derived default: the capability is granted by an explicit
   * list entry or by a lane, because offering it unasked is a choice nobody made.
   */
  readonly explicitOnly?: boolean;
}

// The task list, the plan-mode switch: nothing to reach, nothing to approve.
const NONE: Reach = {
  name: "planning",
  files: "none",
  network: false,
  needsApproval: false,
};
const READ: Reach = {
  name: "read",
  files: "read",
  network: false,
  needsApproval: false,
};
const WRITE: Reach = {
  name: "write",
  files: "write",
  network: false,
  needsApproval: false,
};
// Reaches the network; its filesystem is not this child's filesystem.
const NETWORK: Reach = {
  name: "network",
  files: "none",
  network: true,
  needsApproval: false,
};
/**
 * Runs arbitrary commands, which the tool layer does not sandbox: one shell
 * command can read a key file or write outside the workspace, so a grant here is
 * an approval decision, not a capability decision, and no scope guard can claim
 * to bound it either way.
 */
const APPROVAL: Reach = {
  name: "approval",
  files: "none",
  network: false,
  needsApproval: true,
};
/**
 * Hands control to something that can run commands one hop down: a subagent, a
 * skill, a slash command. A child reaches what it reaches — the files and the
 * network both — and only an approval path may grant it. Stated here, once, in
 * the row, because every guard reads this row and none restates it.
 */
const SPAWN: Reach = {
  name: "spawn",
  files: "write",
  network: true,
  needsApproval: true,
};
/** An MCP tool reaches whatever its server reaches, files and network both. */
const MCP: Reach = {
  name: "mcp",
  files: "write",
  network: true,
  needsApproval: false,
};
/**
 * Browser automation drives a real browser: it reads authenticated pages and
 * types into them, so it reaches the network and is never in a derived default.
 * A lane grants it explicitly, or the profile lists the tools.
 */
const BROWSER: Reach = {
  name: "browser",
  files: "none",
  network: true,
  needsApproval: true,
  explicitOnly: true,
};
/**
 * Listing and reading a skill: instruction files on this machine, read-only. The
 * management tool writes skill files and stays a write the profile must name.
 */
const SKILL: Reach = {
  name: "skill",
  files: "read",
  network: false,
  needsApproval: false,
  explicitOnly: true,
};

const MCP_PREFIX = "mcp__";

export type ToolClass =
  | "read"
  | "write"
  | "network"
  | "approval"
  | "spawn"
  | "planning"
  | "mcp"
  | "browser"
  | "skill";

/**
 * The one table: each row pairs a reach with every base name that has it. A new
 * tool class is one row here, not one membership test in each of four guards —
 * which is how a class used to withhold a harmless tool, or keep a shell, by
 * being added in three places out of four. A name that is absent is
 * unclassified, and a restricted profile refuses it rather than granting it.
 */
const CLASSES: readonly (readonly [Reach, readonly string[]])[] = [
  [WRITE, ["Write", "Edit", "MultiEdit", "NotebookEdit", "NotebookWrite"]],
  [READ, ["Read", "Glob", "Grep", "LS", "NotebookRead"]],
  [NETWORK, ["WebFetch", "WebSearch"]],
  [BROWSER, ["browser_exec", "browser_cdp", "browser_dialog", "browser_vault"]],
  [SKILL, ["skills_list", "skill_view"]],
  [APPROVAL, ["Bash", "BashOutput", "KillShell"]],
  [SPAWN, ["Task", "Agent", "SlashCommand", "Skill"]],
  [NONE, ["TodoWrite", "TodoRead", "ExitPlanMode"]],
];

/**
 * Classification is case-insensitive: `bash` is not a different tool. A name in
 * two rows would resolve to whichever row came last, silently, so the table
 * refuses to build: the invariant is one row per tool, and this is the only place
 * that can check it without the engine having to remember.
 */
const BASE_REACH: ReadonlyMap<string, Reach> = (() => {
  const table = new Map<string, Reach>();
  for (const [row, names] of CLASSES) {
    for (const name of names) {
      const key = name.toLowerCase();
      if (table.has(key)) {
        throw new Error(`Tool ${name} is classified in more than one row.`);
      }
      table.set(key, row);
    }
  }
  return table;
})();

/**
 * The class a tool name belongs to, or null when the table does not know it. The same
 * lookup every guard uses, exported so an adapter can translate a grant into its own
 * vocabulary rather than keeping a second table that could disagree.
 */
export function toolClass(tool: string): ToolClass | null {
  return reach(tool)?.name ?? null;
}

export interface LaneToolAccess {
  /**
   * Whether a lane grants browser access. Null inherits the profile; true grants
   * the network and browser tools on that lane; false withholds them there.
   */
  readonly browser: boolean | null;
  /**
   * Whether a lane grants skill access. Null inherits the profile; true grants
   * the skill tools on that lane; false withholds them there.
   */
  readonly skills: boolean | null;
}

export interface ToolGrantInput {
  readonly allowedTools: readonly string[];
  readonly deniedTools: readonly string[];
  readonly filesystemScope: FilesystemScope;
  readonly networkAccess: boolean;
  /**
   * True when the operator has chosen an automatic approval path for this
   * adapter: Claude's auto-permission mode, or the Hermes smart approvals. Only
   * then does a command tool reach argv, because only then is there a layer that
   * can decide about the command.
   */
  readonly unattendedApprovals: boolean;
  /**
   * True when the adapter can put a permission ask in front of a human. Only
   * then does an approval-class tool become an `ask`: with no one to answer it,
   * the tool stays withheld rather than reaching a child that would block.
   */
  readonly dialogApprovals: boolean;
  /**
   * The column's own answer, when the run sits in one. A lane may widen the
   * profile for these two capabilities — that is what configuring them per lane
   * means — but the profile's explicit `denied_tools` still wins, because a
   * denial is a fact about a tool rather than a default about a class.
   */
  readonly lane?: LaneToolAccess;
  /**
   * The tools this adapter uses to express each lane capability. Names are the
   * adapter's own — `WebFetch` on Claude, `browser_exec` on Hermes — so one
   * decision function serves both without handing either a vocabulary it cannot
   * call.
   */
  readonly laneTools?: LaneToolSet;
}

export interface LaneToolSet {
  readonly browser: readonly string[];
  readonly skills: readonly string[];
}

export interface ToolGrant {
  /** What the child is allowed to call. */
  readonly granted: readonly string[];
  /**
   * Approval-class tools on neither list, so the child asks about the command
   * and a human answers it. Never overlaps `granted` or `denied`.
   */
  readonly ask: readonly string[];
  /** What the child is refused, including what the profile itself denied. */
  readonly denied: readonly string[];
  /** Granted tools the policy withheld, with the reason the brief should show. */
  readonly withheld: readonly {
    readonly tool: string;
    readonly reason: string;
  }[];
}

/**
 * The tool a spec names, without its parameter. A provider accepts
 * `Bash(git:*)`, `Read(/path/**)`, and `WebFetch(domain:x)`; comparing the whole
 * spec against a bare name would let a parameterised grant walk past every rule
 * below, so the class is read from the name and the parameter is never treated
 * as narrowing a decision it does not narrow.
 */
function baseName(tool: string): string {
  const open = tool.indexOf("(");
  return (open === -1 ? tool : tool.slice(0, open)).trim();
}

/** The name looked up in the table: base name, lowercased. */
function className(tool: string): string {
  return baseName(tool).toLowerCase();
}

/** What this tool reaches, or null when the table does not know it. */
function reach(tool: string): Reach | null {
  const name = className(tool);
  if (name.startsWith(MCP_PREFIX)) return MCP;
  return BASE_REACH.get(name) ?? null;
}

/** True when the profile imposes no restriction at all. */
function unrestricted(input: ToolGrantInput): boolean {
  return (
    input.filesystemScope === "workspace" &&
    input.networkAccess &&
    input.unattendedApprovals
  );
}

function scopeBlocks(
  files: Reach["files"],
  scope: FilesystemScope,
): string | null {
  switch (scope) {
    case "workspace":
      return null;
    case "read_only":
      return files === "write"
        ? "the profile's filesystem scope is read_only"
        : null;
    case "none":
      return files === "none"
        ? null
        : "the profile grants no filesystem access";
  }

  // A scope added to the contract before this switch learns it withholds rather
  // than falling through to granted, and the `never` binding is what makes that
  // new value a compile error here. `void` marks it read without pretending the
  // value carries anything the reason could quote.
  const unmapped: never = scope;
  void unmapped;
  return "the profile's filesystem scope is not recognised";
}

/**
 * What an empty allow list means: the tools this scope permits, not nothing.
 *
 * A profile created with "no tools listed" is the common case — the form starts that way —
 * and reading it as "grant nothing" made a perfectly configured board fail every run with
 * `invalid_provider_configuration`, which reads as a bug in the app.
 *
 * Everything that needs an approval path stays out of the derived set, and that is the whole
 * `needsApproval` column, not only the command row: `Task`/`Agent`/`Skill` hand control to a
 * child that runs commands one hop down, so deriving them while withholding `Bash` would
 * describe a grant as command-free that is not. MCP is out too — it reaches whatever its
 * server reaches.
 */
function defaultAllowedTools(input: ToolGrantInput): readonly string[] {
  const allowed: string[] = [];
  for (const [reachClass, names] of CLASSES) {
    // Commands and spawns: an approval path is a precondition, an explicit entry is the
    // only way in, and a derived default is neither.
    if (reachClass.needsApproval) continue;
    if (reachClass.explicitOnly === true) continue;
    if (reachClass.files === "write" && input.filesystemScope !== "workspace") {
      continue;
    }
    if (reachClass.files === "read" && input.filesystemScope === "none") {
      continue;
    }
    if (reachClass.network && !input.networkAccess) continue;
    if (reachClass.needsApproval && !input.unattendedApprovals) continue;
    allowed.push(...names);
  }
  return allowed;
}

export function resolveToolGrant(input: ToolGrantInput): ToolGrant {
  const granted: string[] = [];
  const asked: string[] = [];
  const withheld: { tool: string; reason: string }[] = [];
  const withhold = (tool: string, reason: string): void => {
    withheld.push({ tool, reason });
  };

  // Only a denial of the bare tool widens to its parameterised forms. Denying
  // `Bash(git push:*)` refuses that command, not every command.
  const bareDenials = new Set(
    input.deniedTools.filter((denial) => !denial.includes("(")).map(className),
  );

  // An empty list states no narrowing, not an empty grant; an explicit list is used as-is.
  const allowedTools =
    input.allowedTools.length === 0
      ? defaultAllowedTools(input)
      : input.allowedTools;

  for (const tool of allowedTools) {
    // A denial of the bare tool denies every parameterised form of it.
    if (input.deniedTools.includes(tool) || bareDenials.has(className(tool))) {
      withhold(tool, "the profile denies this tool");
      continue;
    }
    // Every remaining guard reads the same row: the class is decided once.
    const target = reach(tool);
    const scopeReason = scopeBlocks(
      target?.files ?? "none",
      input.filesystemScope,
    );
    if (scopeReason !== null) {
      withhold(tool, scopeReason);
      continue;
    }
    if (!input.networkAccess && target?.network === true) {
      withhold(tool, "the profile grants no network access");
      continue;
    }
    if (!input.unattendedApprovals && target?.needsApproval === true) {
      // With a dialog path open, the ask *is* the decision: the tool reaches
      // neither flag, so the child asks about this command and a human answers
      // it. Without one, the tool stays withheld rather than blocking a child
      // nobody will unblock.
      if (input.dialogApprovals) {
        asked.push(tool);
        continue;
      }
      withhold(
        tool,
        "running commands requires approval and this run has no approval path",
      );
      continue;
    }
    // A name the table does not know is not granted by default: a restricted
    // profile cannot say what it would be granting. A profile that restricts
    // nothing keeps the provider's own vocabulary.
    if (!unrestricted(input) && target === null) {
      withhold(tool, "the profile's scope does not classify this tool");
      continue;
    }
    granted.push(tool);
  }

  // The lane sits above the profile's defaults and below its explicit denials:
  // configuring browser or skill access per lane is exactly the power to grant
  // what the profile's defaults withheld, so the profile's own `denied_tools`
  // is the only thing this may not overrule.
  const lane = input.lane;
  if (lane !== undefined) {
    const browserTools = input.laneTools?.browser ?? [];
    const skillTools = input.laneTools?.skills ?? [];
    const grantLane = (tool: string): void => {
      const wanted = className(tool);
      // A profile denial is a fact about the tool, whichever parameter it names.
      if (input.deniedTools.some((denial) => className(denial) === wanted))
        return;
      // A lane grant never buys filesystem scope: a skill reads instruction files
      // on the machine, and a profile that grants no filesystem access still says no.
      if (
        scopeBlocks(reach(tool)?.files ?? "none", input.filesystemScope) !==
        null
      ) {
        return;
      }
      if (granted.some((entry) => className(entry) === wanted)) return;
      const withheldIndex = withheld.findIndex(
        (entry) => className(entry.tool) === wanted,
      );
      if (withheldIndex !== -1) withheld.splice(withheldIndex, 1);
      const askedIndex = asked.findIndex(
        (entry) => className(entry) === wanted,
      );
      if (askedIndex !== -1) asked.splice(askedIndex, 1);
      granted.push(tool);
    };
    const denyLane = (
      classes: ReadonlySet<string>,
      names: ReadonlySet<string>,
      reason: string,
    ): void => {
      for (let index = granted.length - 1; index >= 0; index -= 1) {
        const tool = granted[index] ?? "";
        const name = className(tool);
        const target = toolClass(tool);
        if ((target !== null && classes.has(target)) || names.has(name)) {
          granted.splice(index, 1);
          withhold(tool, reason);
        }
      }
    };

    if (lane.browser === true) browserTools.forEach(grantLane);
    if (lane.browser === false) {
      denyLane(
        new Set(["network", "browser"]),
        new Set(),
        "the lane withholds browser access",
      );
    }
    if (lane.skills === true) skillTools.forEach(grantLane);
    if (lane.skills === false) {
      denyLane(
        new Set(),
        new Set(skillTools.map(className)),
        "the lane withholds skills",
      );
    }
  }

  const denied = [
    ...input.deniedTools,
    ...withheld.map((entry) => entry.tool),
  ].filter((tool, index, list) => list.indexOf(tool) === index);

  return { granted, ask: asked, denied, withheld };
}
