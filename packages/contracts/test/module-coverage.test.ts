import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as contracts from "../src/index";

/**
 * The barrel is the contracts package's only public surface, and a module can
 * stop being re-exported from it without anything else noticing: the module's own
 * tests import it directly, so they stay green while a consumer of the package
 * loses the export.
 *
 * This reads the modules as text and requires every runtime value they declare to
 * be reachable from the barrel. A new module is therefore covered the day it is
 * added, rather than when somebody remembers this file.
 */

const MODULES = readdirSync(new URL("../src", import.meta.url))
  .filter((file) => file.endsWith(".ts") && file !== "index.ts")
  .map((file) => file.replace(/\.ts$/, ""));

/** `export const x`, `export function x`, `export class x` — runtime values only. */
function exportedValues(module: string): string[] {
  const source = readFileSync(
    new URL(`../src/${module}.ts`, import.meta.url),
    "utf8",
  );
  const names = new Set<string>();
  for (const match of source.matchAll(
    /^export (?:const|let|function|class|async function) ([A-Za-z0-9_]+)/gm,
  )) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return [...names].sort();
}

describe("the package barrel", () => {
  it("finds the modules it is meant to re-export", () => {
    // A guard on the guard: an empty list would make the case below pass for the
    // wrong reason.
    expect(MODULES.length).toBeGreaterThanOrEqual(20);
    expect(MODULES).toContain("artifact");
    expect(MODULES).toContain("reviewer");
  });

  it("re-exports every runtime value each module declares", () => {
    const missing: string[] = [];
    for (const module of MODULES) {
      for (const name of exportedValues(module)) {
        if (!(name in contracts)) missing.push(`${module}: ${name}`);
      }
    }

    expect(
      missing,
      "a value a module declares has to be reachable from `packages/contracts`",
    ).toEqual([]);
  });
});
