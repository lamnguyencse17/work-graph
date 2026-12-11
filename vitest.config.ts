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
  },
});
