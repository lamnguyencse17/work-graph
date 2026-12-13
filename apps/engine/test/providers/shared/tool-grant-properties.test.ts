import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  resolveToolGrant,
  toolClass,
  type ToolGrantInput,
} from "../../../src/providers/shared/tools";

/**
 * `resolveToolGrant` is the one place a profile's stated intent becomes the two
 * lists a provider child is handed, so its failure modes are the expensive kind: a
 * read-only profile that still gets a shell, a network-off profile that still gets
 * `WebFetch`, a denied tool that appears on both lists.
 *
 * The generators build the input from the real tool names plus junk the table does
 * not know, because "unclassified is refused" is one of the properties.
 */

const REAL_TOOLS = [
  "Read",
  "Glob",
  "Write",
  "Edit",
  "Bash",
  "Task",
  "Skill",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  "browser_exec",
  "skill_view",
  "mcp__anything",
  "ExitPlanMode",
];

/** A name from the real vocabulary, or junk the table has never seen. */
const toolName = fc.oneof(
  fc.constantFrom(...REAL_TOOLS),
  // Parameterised specs are legal input and must classify by their base name.
  fc.constantFrom(
    "Bash(git:*)",
    "Read(/repo/**)",
    "WebFetch(domain:example.com)",
  ),
  fc
    .stringMatching(/^[A-Za-z][A-Za-z0-9_]{2,12}$/)
    .filter(
      (name) =>
        toolClass(name) === null &&
        !name.startsWith("mcp__") &&
        !REAL_TOOLS.includes(name),
    ),
);

const input = fc
  .record({
    allowedTools: fc.uniqueArray(toolName, { maxLength: 5 }),
    deniedTools: fc.uniqueArray(toolName, { maxLength: 3 }),
    filesystemScope: fc.constantFrom("workspace", "read_only", "none" as const),
    networkAccess: fc.boolean(),
    unattendedApprovals: fc.boolean(),
    dialogApprovals: fc.boolean(),
  })
  .map((drawn) => drawn as ToolGrantInput);

/**
 * `denied` is the whole refusal list, and `withheld` is the subset of it that carries
 * a reason a brief can print — so the two overlap by design, and the disjoint lists
 * are `granted`, `ask` and `denied`.
 */
function decisionLists(grant: ReturnType<typeof resolveToolGrant>): string[] {
  return [...grant.granted, ...grant.ask, ...grant.denied];
}

/** The reach a granted tool has, read back through the exported classifier. */
function classesOf(names: readonly string[]): (string | null)[] {
  return names.map((name) => toolClass(name));
}

describe("the tool grant", () => {
  it("never puts one tool on two of the three decision lists", () => {
    // A tool that is both granted and denied is a child whose behaviour depends on
    // which list its adapter happens to read first.
    fc.assert(
      fc.property(input, (drawn) => {
        const names = decisionLists(resolveToolGrant(drawn));
        expect(new Set(names).size).toBe(names.length);
      }),
    );
  });

  it("explains every refusal it lists, and refuses everything it explains", () => {
    // `withheld` is the reason a brief shows; it has to name a subset of `denied`,
    // or a person reads "we withheld X" about a tool the child was handed.
    fc.assert(
      fc.property(input, (drawn) => {
        const grant = resolveToolGrant(drawn);
        for (const entry of grant.withheld) {
          expect(grant.denied).toContain(entry.tool);
          expect(grant.granted).not.toContain(entry.tool);
        }
      }),
    );
  });

  it("keeps a denied tool denied, whatever else the input says", () => {
    fc.assert(
      fc.property(input, (drawn) => {
        const grant = resolveToolGrant(drawn);
        for (const denied of drawn.deniedTools) {
          expect(grant.granted).not.toContain(denied);
          expect(grant.denied).toContain(denied);
        }
      }),
    );
  });

  it("refuses a tool the table does not know, when the profile restricts anything", () => {
    // The documented contract: a restricted profile cannot say what it would be
    // granting. A profile that restricts nothing keeps the provider's own
    // vocabulary, so it is excluded here rather than asserted against.
    fc.assert(
      fc.property(input, (drawn) => {
        // The source's own `unrestricted`, which reads the three capability flags
        // and not the denial list — a denial narrows the grant without making the
        // profile a restricted one, so a denied profile still keeps unknown names.
        const unrestricted =
          drawn.filesystemScope === "workspace" &&
          drawn.networkAccess &&
          drawn.unattendedApprovals;
        fc.pre(!unrestricted);

        const grant = resolveToolGrant(drawn);
        for (const granted of grant.granted) {
          expect(toolClass(granted)).not.toBeNull();
        }
      }),
    );
  });

  it("grants nothing that writes when the scope is read-only or none", () => {
    fc.assert(
      fc.property(input, (drawn) => {
        fc.pre(drawn.filesystemScope !== "workspace");
        const grant = resolveToolGrant(drawn);
        expect(classesOf(grant.granted)).not.toContain("write");
        expect(classesOf(grant.granted)).not.toContain("spawn");
        expect(classesOf(grant.granted)).not.toContain("mcp");
      }),
    );
  });

  it("grants nothing that leaves the machine when network access is off", () => {
    fc.assert(
      fc.property(input, (drawn) => {
        fc.pre(!drawn.networkAccess);
        const grant = resolveToolGrant(drawn);
        expect(classesOf(grant.granted)).not.toContain("network");
        expect(classesOf(grant.granted)).not.toContain("mcp");
        expect(classesOf(grant.granted)).not.toContain("browser");
      }),
    );
  });

  it("asks about nothing that reads or writes quietly", () => {
    // `ask` is a question put to a person, so it may only hold a tool whose row
    // needs approval — a command, a spawn, or the browser. Asking about `Read`
    // would be noise that trains people to click through.
    const ASKABLE = ["approval", "spawn", "browser"];
    fc.assert(
      fc.property(input, (drawn) => {
        const grant = resolveToolGrant(drawn);
        for (const asked of grant.ask) {
          expect(ASKABLE).toContain(toolClass(asked));
        }
      }),
    );
  });

  it("withholds with a reason a brief can print", () => {
    fc.assert(
      fc.property(input, (drawn) => {
        const grant = resolveToolGrant(drawn);
        for (const entry of grant.withheld) {
          expect(entry.reason.length).toBeGreaterThan(0);
          expect(grant.granted).not.toContain(entry.tool);
        }
      }),
    );
  });
});
