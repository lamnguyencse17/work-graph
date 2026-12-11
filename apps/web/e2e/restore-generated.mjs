/**
 * Puts a generated file back after the suite has run.
 *
 * `next dev` — which the browser suite starts — rewrites `next-env.d.ts` to point at the dev
 * type output, while the committed form is what `next build` writes. Left alone, every e2e run
 * ends with a dirty tree and the file rides into whatever commit comes next, which happened twice.
 *
 * Only that path is restored, and only when it is tracked, so a checkout without it is left as
 * it is.
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const GENERATED = "apps/web/next-env.d.ts";

try {
  execFileSync("git", ["checkout", "--", GENERATED], {
    cwd: REPO,
    stdio: "ignore",
  });
} catch {
  // Not a git checkout, or the file is untracked: nothing to restore.
}
