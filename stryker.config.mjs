/**
 * Mutation testing over the code where a wrong answer is a wrong decision rather
 * than a wrong pixel: the ordering and policy of the graph, the transition
 * validator, and the tool grant.
 *
 * A test that runs the code without asserting on the difference is invisible to
 * coverage but visible here, which is the point: these three surfaces decide what a
 * child is allowed to do and which work may move.
 */
export default {
  // Declared, not discovered: pnpm keeps plugins out of the root `node_modules`
  // tree Stryker searches, so an undeclared runner reports "no TestRunner plugins
  // were loaded" and stops before the first mutant.
  plugins: ["@stryker-mutator/vitest-runner"],
  testRunner: "vitest",
  // The suite this measures is the unit suite; the performance files measure wall
  // clock and the e2e specs need a browser, so both stay out.
  vitest: { configFile: "vitest.config.ts" },
  mutate: [
    "packages/graph/src/**/*.ts",
    "packages/workflow/src/validate-transition.ts",
    "apps/engine/src/providers/shared/tools.ts",
  ],
  // Type declarations carry no behaviour and would report as survivors nobody can
  // kill.
  ignorePatterns: ["**/*.d.ts"],
  reporters: ["clear-text", "progress", "json"],
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  thresholds: {
    // 85 is the plan's floor. `break` makes the exit status depend on it, so the
    // gate fails a run rather than printing a number somebody reads.
    high: 85,
    low: 85,
    break: 85,
  },
  timeoutMS: 30_000,
  // Half the cores, matching the vitest config: these tests spawn provider and
  // engine children, and oversubscribing turns a green mutant red.
  concurrency: 4,
  tempDirName: ".stryker-tmp",
  cleanTempDir: true,
};
