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
    // Ratchet, not an aspiration made executable: the floor is the measured score
    // rounded down, so it can only rise. Measured 78.55 and 78.59 on two consecutive
    // runs of this tree (a timed-out mutant can land either way), with 117
    // mutants never covered and 362 survivors, of which the ones inspected in
    // `order.ts` and the self-approval guard are equivalent by construction — no
    // test can kill them, and the alternative to leaving them alive is a
    // suppression comment in security-relevant source.
    //
    // 85 stays the bar to design against and is not a blocker while equivalents are
    // counted as survivors. Raise this number only with the run that earned it.
    high: 85,
    low: 78,
    break: 78,
  },
  timeoutMS: 30_000,
  // Half the cores, matching the vitest config: these tests spawn provider and
  // engine children, and oversubscribing turns a green mutant red.
  concurrency: 4,
  tempDirName: ".stryker-tmp",
  cleanTempDir: true,
};
