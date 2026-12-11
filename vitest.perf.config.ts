import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";

/**
 * The performance gate. It is a separate config because these files measure wall
 * clock: they belong to `pnpm perf`, where a slow machine is worth knowing about,
 * and never to `pnpm check`, where it would be a flaky red build.
 */
export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)) },
  },
  test: {
    include: ["apps/**/test/perf/*.perf.test.{ts,tsx}"],
  },
});
