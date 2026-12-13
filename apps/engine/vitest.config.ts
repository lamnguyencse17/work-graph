import { fileURLToPath, URL } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

/**
 * The engine's own test config, so a filtered run inside this package behaves
 * like the root gate: performance files measure wall clock and belong to
 * `pnpm perf`, never to a unit-test filter. The process-spawning suites (the
 * provider adapters, the Fastify runtime) also need more than vitest's default
 * five seconds when several run at once.
 */
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    exclude: [...configDefaults.exclude, "**/e2e/**", "**/*.perf.test.*"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: "50%",
  },
});
