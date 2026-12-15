import { describe, expect, it, vi } from "vitest";

import { main } from "../src/cli";
import { scoreResponse } from "../src/fixture";
import { EXPECTED_CASE_COUNT, loadCases } from "../src/load";
import { RULES } from "../src/rules";

describe("the fixture tree", () => {
  it("holds exactly the promised number of cases", async () => {
    const cases = await loadCases();
    expect(cases).toHaveLength(EXPECTED_CASE_COUNT);
    expect(EXPECTED_CASE_COUNT).toBe(25);
  });

  it("covers every rule, and every case names a rule", async () => {
    const cases = await loadCases();
    for (const rule of RULES) {
      expect(
        cases.filter((entry) => entry.rule === rule.id).length,
        `${rule.id} needs at least one case`,
      ).toBeGreaterThanOrEqual(1);
    }
    expect(new Set(cases.map((entry) => entry.id)).size).toBe(cases.length);
  });

  it("scores each gold pair in opposite directions", async () => {
    const cases = await loadCases();
    for (const entry of cases) {
      expect(
        scoreResponse(entry, entry.samples.compliant).verdict,
        `${entry.id}: compliant sample`,
      ).toBe("pass");
      expect(
        scoreResponse(entry, entry.samples.violating).verdict,
        `${entry.id}: violating sample`,
      ).toBe("fail");
    }
  });
});

describe("the dry-run command", () => {
  it("exits 0 and reports 25/25 without calling a model", async () => {
    const output: string[] = [];
    const log = vi
      .spyOn(console, "log")
      .mockImplementation(
        (...args: unknown[]) => void output.push(args.map(String).join(" ")),
      );
    try {
      await expect(main(["--dry-run"])).resolves.toBe(0);
    } finally {
      log.mockRestore();
    }
    const text = output.join("\n");
    expect(text).toContain("cases: 25/25 loaded");
    expect(text).toContain("rules: 8/8 covered");
    expect(text).toContain("result: PASS - 25/25 cases discriminate");
  });

  it("refuses an invocation with no mode rather than guessing one", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(main([])).resolves.toBe(2);
    } finally {
      error.mockRestore();
    }
  });

  it("refuses a live run without the operator's authorization", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const previous = process.env.WORK_GRAPH_EVAL_AUTHORIZED;
    delete process.env.WORK_GRAPH_EVAL_AUTHORIZED;
    try {
      await expect(main(["--live", "--subject-cmd", "true"])).resolves.toBe(2);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("WORK_GRAPH_EVAL_AUTHORIZED=1"),
      );
    } finally {
      error.mockRestore();
      if (previous !== undefined) {
        process.env.WORK_GRAPH_EVAL_AUTHORIZED = previous;
      }
    }
  });
});
