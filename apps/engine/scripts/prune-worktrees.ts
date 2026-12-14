/**
 * Remove this system's own git worktrees.
 *
 * A lane with `workspace_mode: "git_worktree"` gives each node a checkout on
 * `wg/<node-id>`. When the card is done those checkouts pile up, and removing one
 * by hand is exactly the kind of `rm -rf` a cleanup command exists to replace.
 * This command only touches what `git worktree list` reports, only under the
 * `wg/` branch prefix, and only removes anything when it is told to:
 *
 *   pnpm worktree:prune --repo ~/code/project          # list candidates
 *   pnpm worktree:prune --repo ~/code/project --apply  # remove them
 *
 * `WORK_GRAPH_WORKTREE_REPO` stands in for `--repo`, so the command reads the
 * same setting the engine does. Branches are kept: they hold the commits a run
 * made, and deleting them is not a cleanup.
 */
import { pruneWorktrees } from "../src/runtime/git-worktree";

const USAGE = `Prune work graph worktrees.

Usage:
  pnpm worktree:prune [--repo <path>] [--prefix wg/] [--apply]

Options:
  --repo <path>      Repository to prune; defaults to WORK_GRAPH_WORKTREE_REPO.
  --prefix <ref>     Branch prefix this command owns (default: wg/).
  --apply            Actually remove. Without it nothing is deleted.
`;

interface Options {
  readonly repoPath: string;
  readonly prefix: string;
  readonly apply: boolean;
}

class UsageError extends Error {}

function parse(argv: readonly string[]): Options {
  let repoPath = process.env.WORK_GRAPH_WORKTREE_REPO ?? "";
  let prefix = "wg/";
  let apply = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    switch (flag) {
      case "--apply":
        apply = true;
        break;
      case "--help":
      case "-h":
        throw new UsageError("");
      case "--repo": {
        const value = argv[index + 1];
        if (value === undefined) throw new UsageError("--repo needs a path");
        repoPath = value;
        index += 1;
        break;
      }
      case "--prefix": {
        const value = argv[index + 1];
        if (value === undefined)
          throw new UsageError("--prefix needs a ref prefix");
        prefix = value;
        index += 1;
        break;
      }
      default:
        throw new UsageError(`unknown argument: ${String(flag)}`);
    }
  }
  if (repoPath.trim() === "") {
    throw new UsageError(
      "--repo is required (or set WORK_GRAPH_WORKTREE_REPO)",
    );
  }
  return { repoPath, prefix, apply };
}

let options: Options;
try {
  options = parse(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    if (error.message !== "") console.error(`${error.message}\n`);
    console.error(USAGE);
    process.exitCode = error.message === "" ? 0 : 2;
    options = { repoPath: "", prefix: "", apply: false };
  } else {
    throw error;
  }
}

if (options.repoPath !== "") {
  try {
    const report = pruneWorktrees({
      repoPath: options.repoPath,
      dryRun: !options.apply,
      branchPrefix: options.prefix,
    });
    console.log(
      `${report.dryRun ? "would remove" : "removed"} ${report.removed.length} worktree(s) under ${options.prefix}`,
    );
    for (const entry of report.removed) {
      console.log(
        `  ${entry.prunable ? "stale " : "branch"} ${entry.branch ?? "-"} ${entry.path}`,
      );
    }
    console.log(
      `kept ${report.kept.length} worktree(s) outside ${options.prefix}`,
    );
    if (report.dryRun && report.removed.length > 0) {
      console.log("nothing was deleted; re-run with --apply to remove them");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
