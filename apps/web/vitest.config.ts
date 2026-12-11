import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Performance files measure wall clock; they run from `pnpm perf`.
  test: {
    exclude: [...configDefaults.exclude, "**/e2e/**", "**/*.perf.test.*"],
  },
});
