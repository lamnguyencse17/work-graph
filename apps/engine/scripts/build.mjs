import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Builds the artifact a desktop shell runs: one file plus its migrations.
 *
 * `tsc` alone is not enough, for two reasons found by trying to launch the packaged
 * app. It keeps the specifiers it is given, and this project's relative imports have
 * no extension, so Node's ESM resolver refuses them. Worse, the workspace packages
 * publish `"exports": "./src/index.ts"`, so even a fixed emit imports TypeScript
 * source at runtime.
 *
 * A bundle answers both: the workspace packages are compiled in, and the only thing
 * left external is `better-sqlite3`, whose native binding has to ship beside it.
 *
 * Format is ESM with a `createRequire` banner rather than CJS: several dependencies
 * call `new URL(import.meta.url)`, which esbuild's CJS shim breaks, while every
 * `require` inside fastify's CJS chain needs a real one in ESM.
 */

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, "..");
const require = createRequire(join(packageRoot, "package.json"));
const esbuild = require("esbuild");

const dist = join(packageRoot, "dist");

async function main() {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });

  await esbuild.build({
    entryPoints: [join(packageRoot, "src/server.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: join(dist, "server.bundle.mjs"),
    external: ["better-sqlite3"],
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    logLevel: "error",
  });

  cpSync(join(packageRoot, "migrations"), join(dist, "migrations"), {
    recursive: true,
  });

  // A type-checked build is a separate gate (`pnpm typecheck`); the bundle is what
  // runs, so leaving tsc here would only slow the loop down without changing output.
  execFileSync("node", ["--check", join(dist, "server.bundle.mjs")], {
    stdio: "inherit",
  });
  console.log("built dist/server.bundle.mjs and dist/migrations");
}

await main();
