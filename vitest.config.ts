import { fileURLToPath, URL } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)) },
  },
  test: {
    // Performance files measure wall clock; they run from `pnpm perf`.
    exclude: [...configDefaults.exclude, "**/e2e/**", "**/*.perf.test.*"],
    // Several suites spawn real child processes (provider CLIs, the Fastify
    // engine). Vitest's 5s default is a wall-clock budget, so an oversubscribed
    // machine fails healthy tests with TestTimeoutError; the tests' own waits
    // still bound each assertion.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One worker per two cores: spawning a child per file on every core
    // oversubscribes the box and turns green suites red.
    maxWorkers: "50%",
    coverage: {
      provider: "v8",
      // Measured on this tree, not chosen: 91.51% statements, 85.38% branches,
      // 96.7% functions, 93.76% lines across these paths. Each floor sits one
      // point under the measurement so the gate holds today and fails on a real
      // drop, rather than on a rounding of the last run.
      thresholds: {
        statements: 91,
        branches: 85,
        functions: 96,
        lines: 93,
      },
      include: ["packages/*/src/**", "apps/engine/src/runtime/**"],
      exclude: ["**/*.d.ts"],
      reporter: ["text-summary", "json-summary"],
    },
  },
});
