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
  },
});
