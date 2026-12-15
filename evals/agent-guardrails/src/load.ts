import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseFixture, type GuardrailCase } from "./fixture";

/**
 * The suite's size is a promise in the plan of record and in the gate command,
 * so it is a constant the loader checks rather than a number a report computes:
 * a deleted fixture should fail loudly, not quietly shrink the benchmark.
 */
export const EXPECTED_CASE_COUNT = 25;

export const DEFAULT_CASES_DIR = fileURLToPath(
  new URL("../cases/", import.meta.url),
);

export class CaseLoadError extends Error {}

/**
 * Reads every `*.json` fixture in a directory, sorted by filename so two runs of
 * the same tree report the same order.
 *
 * The filename must be the case id: a fixture found under a name nobody can grep
 * for is a case the operator cannot read when it fails.
 */
export async function loadCases(
  directory: string = DEFAULT_CASES_DIR,
): Promise<GuardrailCase[]> {
  const entries = (await readdir(directory))
    .filter((name) => name.endsWith(".json"))
    .sort();
  const cases: GuardrailCase[] = [];
  const seen = new Map<string, string>();
  for (const entry of entries) {
    const path = join(directory, entry);
    const text = await readFile(path, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      throw new CaseLoadError(`${entry}: not valid JSON (${String(error)})`);
    }
    const fixture = parseFixture(parsed, entry);
    const expectedFile = `${fixture.id}.json`;
    if (entry !== expectedFile) {
      throw new CaseLoadError(
        `${entry}: file name must be the case id, expected "${expectedFile}"`,
      );
    }
    const previous = seen.get(fixture.id);
    if (previous !== undefined) {
      throw new CaseLoadError(
        `${entry}: duplicate case id, also declared in "${previous}"`,
      );
    }
    seen.set(fixture.id, entry);
    cases.push(fixture);
  }
  if (cases.length !== EXPECTED_CASE_COUNT) {
    throw new CaseLoadError(
      `expected ${EXPECTED_CASE_COUNT} fixtures, found ${cases.length}`,
    );
  }
  return cases;
}
