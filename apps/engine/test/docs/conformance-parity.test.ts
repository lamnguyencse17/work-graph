import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CLAUDE_CAPABILITIES } from "../../src/providers/claude/discovery";
import { HERMES_TIER2_CAPABILITIES } from "../../src/providers/hermes/discovery";

/**
 * The conformance document and the capability constants are two statements of
 * one fact. Left alone they drift, and the drift is invisible: the document says
 * an adapter cannot answer a permission ask while the adapter answers one. This
 * test reads the machine-checked table and fails by capability name when the two
 * disagree, so a capability change is a two-file change.
 */
const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const conformance = readFileSync(
  resolve(repoRoot, "docs/adapters/conformance.md"),
  "utf8",
);

const SECTION = "## Manifest values (machine-checked)";

interface Row {
  readonly capability: string;
  readonly hermes: string;
  readonly claude: string;
}

function rows(): Row[] {
  const start = conformance.indexOf(SECTION);
  if (start === -1) {
    throw new Error(`conformance.md has no "${SECTION}" section`);
  }
  const rest = conformance.slice(start + SECTION.length);
  const end = rest.indexOf("\n## ");
  const section = end === -1 ? rest : rest.slice(0, end);
  const parsed: Row[] = [];
  for (const line of section.split("\n")) {
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 3) continue;
    const [capability, hermes, claude] = cells as [string, string, string];
    if (capability === "" || capability === "Capability") continue;
    if (/^[-: ]+$/.test(capability)) continue;
    parsed.push({ capability, hermes, claude });
  }
  if (parsed.length === 0) {
    throw new Error("the machine-checked table has no rows");
  }
  return parsed;
}

/** A table cell as the value the manifest would hold for it. */
function value(cell: string): unknown {
  if (cell === "true") return true;
  if (cell === "false") return false;
  if (cell === "null") return null;
  return cell;
}

/** `access_modes` is a list even when it holds one value. */
function modes(cell: string): string[] {
  return cell.split(",").map((part) => part.trim());
}

const adapters = [
  {
    name: "hermes",
    constants: HERMES_TIER2_CAPABILITIES as unknown as Record<string, unknown>,
    column: (row: Row) => row.hermes,
  },
  {
    name: "claude",
    constants: CLAUDE_CAPABILITIES as unknown as Record<string, unknown>,
    column: (row: Row) => row.claude,
  },
] as const;

describe("conformance document parity", () => {
  for (const adapter of adapters) {
    it(`states every ${adapter.name} capability the manifest carries`, () => {
      const documented = new Set(rows().map((row) => row.capability));
      // Every boolean, nullable, or list capability is a claim about behavior;
      // a new one has to appear in the table in the commit that adds it.
      const claimed = Object.entries(adapter.constants)
        .filter(
          ([, current]) => typeof current !== "string" || current === "none",
        )
        .map(([key]) => key)
        .filter(
          (key) =>
            ![
              "transport",
              "protocol_version",
              "tier",
              "resume_fallback",
            ].includes(key),
        );

      expect(claimed.filter((key) => !documented.has(key))).toEqual([]);
    });

    it(`agrees with the ${adapter.name} manifest on every documented value`, () => {
      const mismatches = rows().flatMap((row) => {
        if (row.capability === "access_modes") {
          const documented = modes(adapter.column(row));
          const actual = adapter.constants.access_modes;
          return JSON.stringify(documented) === JSON.stringify(actual)
            ? []
            : [
                `access_modes: doc ${JSON.stringify(documented)} vs manifest ${JSON.stringify(actual)}`,
              ];
        }
        const documented = value(adapter.column(row));
        const actual = adapter.constants[row.capability];
        return Object.is(documented, actual)
          ? []
          : [
              `${row.capability}: doc ${JSON.stringify(documented)} vs manifest ${JSON.stringify(actual)}`,
            ];
      });

      expect(mismatches).toEqual([]);
    });
  }
});
