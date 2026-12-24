import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  assertCleanRepository,
  captureDiffSummary,
  createNodeWorktree,
  defaultGitExecutor,
  GitWorktreeError,
  isGitWorktree,
  listWorktrees,
  pruneWorktrees,
  readBaseCommit,
  removeNodeWorktree,
  worktreeBranch,
} from "../../src/runtime/git-worktree";

function git(args: readonly string[], cwd: string): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

let root: string;
let repoPath: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "work-graph-worktree-")));
  repoPath = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repoPath], {
    stdio: "ignore",
  });
  git(["config", "user.email", "engine@work-graph.test"], repoPath);
  git(["config", "user.name", "Work Graph"], repoPath);
  writeFileSync(join(repoPath, "README.md"), "# Fixture\n");
  git(["add", "README.md"], repoPath);
  git(["commit", "-q", "-m", "initial"], repoPath);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function worktreePath(name = "run-1"): string {
  return join(root, "workspaces", "b_1", "n_1", name);
}

function reasonOf(error: unknown): string {
  if (!(error instanceof GitWorktreeError)) {
    throw new Error(`expected a GitWorktreeError, received ${String(error)}`);
  }
  return error.reason;
}

describe("worktreeBranch", () => {
  it("names the branch after the node", () => {
    expect(worktreeBranch("n_abc-1")).toBe("wg/n_abc-1");
  });

  it("refuses an id that cannot be a ref", () => {
    expect(() => worktreeBranch("n/../x")).toThrow(GitWorktreeError);
    try {
      worktreeBranch("n/../x");
    } catch (error) {
      expect(reasonOf(error)).toBe("workspace_worktree_unknown_branch");
    }
  });
});

describe("createNodeWorktree", () => {
  it("creates a linked worktree on the node's branch, cut from HEAD", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });

    expect(created.branch).toBe("wg/n_1");
    expect(created.path).toBe(worktreePath());
    expect(isGitWorktree(created.path)).toBe(true);
    // A linked worktree has a `.git` file, and the main checkout does not.
    expect(isGitWorktree(repoPath)).toBe(false);
    expect(
      git(["rev-parse", "--abbrev-ref", "HEAD"], created.path).trim(),
    ).toBe("wg/n_1");
    expect(git(["rev-parse", "HEAD"], created.path).trim()).toBe(
      created.baseCommit,
    );
    expect(readBaseCommit(created.path)).toBe(created.baseCommit);
    expect(existsSync(join(created.path, "README.md"))).toBe(true);
  });

  it("refuses a path that is not a git repository", () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    expect(() =>
      createNodeWorktree({
        repoPath: plain,
        worktreePath: worktreePath(),
        nodeId: "n_1",
      }),
    ).toThrow(/not a git repository/u);
    expect(existsSync(worktreePath())).toBe(false);
  });

  it("refuses a repository with uncommitted changes", () => {
    writeFileSync(join(repoPath, "uncommitted.txt"), "half a change\n");
    try {
      createNodeWorktree({
        repoPath,
        worktreePath: worktreePath(),
        nodeId: "n_1",
      });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(reasonOf(error)).toBe("workspace_worktree_dirty_repository");
    }
    // Nothing was created: the branch is the other half of the refusal.
    expect(existsSync(worktreePath())).toBe(false);
    expect(git(["branch", "--list", "wg/n_1"], repoPath).trim()).toBe("");
  });

  it("refuses a branch that already exists", () => {
    git(["branch", "wg/n_1"], repoPath);
    try {
      createNodeWorktree({
        repoPath,
        worktreePath: worktreePath(),
        nodeId: "n_1",
      });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(reasonOf(error)).toBe("workspace_worktree_branch_exists");
    }
  });

  it("refuses a worktree path that already exists", () => {
    mkdirSync(worktreePath(), { recursive: true });
    try {
      createNodeWorktree({
        repoPath,
        worktreePath: worktreePath(),
        nodeId: "n_1",
      });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(reasonOf(error)).toBe("workspace_worktree_worktree_path_exists");
    }
  });

  it("maps a git refusal to a typed error without needing a binary", () => {
    const created = () =>
      createNodeWorktree({
        repoPath: "/does/not/exist",
        worktreePath: worktreePath(),
        nodeId: "n_1",
        git: () => ({
          status: 128,
          stdout: "",
          stderr: "fatal: not a git repo",
        }),
      });
    try {
      created();
      throw new Error("expected a refusal");
    } catch (error) {
      expect(reasonOf(error)).toBe("workspace_worktree_not_a_repository");
    }
  });
});

describe("captureDiffSummary", () => {
  it("names a modified and a new file, and excludes artifacts", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });
    writeFileSync(join(created.path, "README.md"), "# Fixture\nmore\n");
    writeFileSync(join(created.path, "feature.ts"), "export const x = 1;\n");
    mkdirSync(join(created.path, "artifacts"));
    writeFileSync(join(created.path, "artifacts", "report.md"), "a report\n");

    const summary = captureDiffSummary({ worktreePath: created.path });

    expect(summary.base).toBe(created.baseCommit);
    expect(summary.text).toContain("README.md");
    // A brand-new file is only visible because the capture asks git for it.
    expect(summary.text).toContain("feature.ts");
    expect(summary.text).not.toContain("report.md");
    expect(summary.filesChanged).toBe(2);
  });

  it("leaves the index as it found it", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });
    writeFileSync(join(created.path, "feature.ts"), "export const x = 1;\n");

    captureDiffSummary({ worktreePath: created.path });

    // The intent-to-add entry must be gone: a staged-by-nobody index would make
    // the next capture compare against a state no person created.
    expect(git(["diff", "--cached", "--name-only"], created.path).trim()).toBe(
      "",
    );
    expect(git(["status", "--porcelain"], created.path).trim()).toBe(
      "?? feature.ts",
    );
  });

  it("reports no changes rather than an empty document", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });
    const summary = captureDiffSummary({ worktreePath: created.path });
    expect(summary.filesChanged).toBe(0);
    expect(summary.text).toContain(`No changes against ${created.baseCommit}.`);
  });

  it("clips past its bound", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });
    // Two changed files are enough once the bound is small: the header alone is
    // longer than this, and a summary that silently overran its bound would be
    // the failure this asserts against.
    writeFileSync(join(created.path, "README.md"), "# Fixture\nmore\n");
    writeFileSync(join(created.path, "feature.ts"), "export const x = 1;\n");
    const summary = captureDiffSummary({
      worktreePath: created.path,
      maxBytes: 120,
    });
    expect(summary.text).toContain("_(clipped at 120 bytes)_");
    expect(Buffer.byteLength(summary.text, "utf8")).toBeLessThan(400);
  });

  it("includes a commit the run made, because the base is recorded", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });
    writeFileSync(join(created.path, "committed.ts"), "export const y = 2;\n");
    git(["add", "committed.ts"], created.path);
    git(["commit", "-q", "-m", "run work"], created.path);

    const summary = captureDiffSummary({ worktreePath: created.path });

    expect(summary.text).toContain("committed.ts");
  });
});

describe("removeNodeWorktree", () => {
  it("refuses a dirty worktree, then removes it when forced, keeping the branch", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });
    writeFileSync(join(created.path, "uncommitted.ts"), "wip\n");

    expect(() =>
      removeNodeWorktree({ repoPath, worktreePath: created.path }),
    ).toThrow(GitWorktreeError);
    expect(existsSync(created.path)).toBe(true);

    removeNodeWorktree({
      repoPath,
      worktreePath: created.path,
      force: true,
    });

    expect(existsSync(created.path)).toBe(false);
    expect(
      listWorktrees(repoPath).some(
        (entry) => realpathSync(entry.path) === created.path,
      ),
    ).toBe(false);
    // The commits the run made are the reason the worktree existed.
    expect(git(["branch", "--list", "wg/n_1"], repoPath).trim()).toContain(
      "wg/n_1",
    );
  });

  it("removes a worktree named in another spelling of the same path", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath(),
      nodeId: "n_1",
    });
    // One directory has more than one spelling: Windows ignores case and also
    // hands out 8.3 short names, and a link is the POSIX equivalent of addressing
    // the same tree by another route. Comparing spellings would refuse a real
    // worktree, which is the failure this pins.
    let alias = created.path.toUpperCase();
    if (process.platform !== "win32") {
      const link = join(root, "alias-workspaces");
      symlinkSync(join(root, "workspaces"), link, "dir");
      alias = join(link, "b_1", "n_1", "run-1");
    }

    // The directory's own spelling, taken while it still exists: git prints the
    // long form of a path the environment may have handed over short.
    const canonical = realpathSync.native(created.path);

    const removed = removeNodeWorktree({ repoPath, worktreePath: alias });

    expect(resolve(removed.path)).toBe(canonical);
    expect(existsSync(created.path)).toBe(false);
  });

  it("refuses a directory git does not call a worktree", () => {
    const stray = join(root, "stray");
    mkdirSync(stray);
    try {
      removeNodeWorktree({ repoPath, worktreePath: stray });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(reasonOf(error)).toBe("workspace_worktree_not_a_worktree");
    }
    expect(existsSync(stray)).toBe(true);
  });
});

describe("pruneWorktrees", () => {
  it("lists this system's worktrees without deleting them until asked", () => {
    const mine = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath("run-1"),
      nodeId: "n_1",
    });
    const theirs = join(root, "theirs");
    git(["worktree", "add", "-b", "feature/theirs", theirs, "HEAD"], repoPath);

    const listed = pruneWorktrees({ repoPath, dryRun: true });
    expect(listed.removed.map((entry) => entry.branch)).toEqual(["wg/n_1"]);
    expect(listed.kept.map((entry) => entry.branch)).toContain(
      "feature/theirs",
    );
    expect(existsSync(mine.path)).toBe(true);

    const applied = pruneWorktrees({ repoPath, dryRun: false });
    expect(applied.removed.map((entry) => entry.branch)).toEqual(["wg/n_1"]);
    expect(existsSync(mine.path)).toBe(false);
    // A person's own checkout is not this command's to remove.
    expect(existsSync(theirs)).toBe(true);
  });

  it("treats a missing directory as prunable and clears its bookkeeping", () => {
    const created = createNodeWorktree({
      repoPath,
      worktreePath: worktreePath("run-1"),
      nodeId: "n_1",
    });
    rmSync(created.path, { recursive: true, force: true });

    const listed = pruneWorktrees({ repoPath, dryRun: true });
    expect(listed.removed.map((entry) => entry.prunable)).toEqual([true]);

    const applied = pruneWorktrees({ repoPath, dryRun: false });
    expect(applied.removed).toHaveLength(1);
    expect(listWorktrees(repoPath)).toHaveLength(1);
  });
});

describe("assertCleanRepository", () => {
  it("passes a clean repository and names a dirty one", () => {
    expect(() => assertCleanRepository(repoPath)).not.toThrow();
    writeFileSync(join(repoPath, "dirty.txt"), "x\n");
    expect(() => assertCleanRepository(repoPath)).toThrow(
      /uncommitted change/u,
    );
  });

  it("uses the injected executor, so the check is testable without git", () => {
    const calls: string[][] = [];
    assertCleanRepository("/tmp/whatever", (args) => {
      calls.push([...args]);
      return { status: 0, stdout: "", stderr: "" };
    });
    expect(calls).toEqual([["status", "--porcelain"]]);
  });
});

describe("defaultGitExecutor", () => {
  it("reports a failing command instead of throwing", () => {
    const result = defaultGitExecutor(["rev-parse", "--verify", "nope"], root);
    expect(result.status).not.toBe(0);
    expect(result.stderr.length).toBeGreaterThan(0);
  });
});
