import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { ProviderRunError } from "./provider";

/**
 * Per-node Git worktree isolation.
 *
 * A coding run normally shares the node's workspace and leaves whatever it
 * wrote there. Two nodes coding at once then edit the same files, and the diff
 * that explains a run disappears the moment a retry overwrites it. This module
 * gives one node its own checkout on `wg/<node-id>`, and captures the diff it
 * produced as an artifact, so a run's change is a fact in the graph instead of a
 * sentence in its summary.
 *
 * Nothing here is on by default: a lane opts in with `workspace_mode:
 * "git_worktree"` (`packages/contracts/src/column.ts`), and every refusal below
 * is a message a person can act on rather than a run that silently degrades.
 */

/** The branch a node's worktree is checked out on. */
const BRANCH_PREFIX = "wg/";
/** The directory a run's own deliverables are registered from. */
const ARTIFACTS_DIR = "artifacts";
/** Where the base commit is recorded, beside the worktree rather than inside it. */
const BASE_RECORD = ".wg-base";
/** A diff summary is a summary: past this it is clipped, not paged. */
export const DIFF_SUMMARY_MAX_BYTES = 64 * 1024;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;
const SAFE_BRANCH = /^[A-Za-z0-9._\-/]+$/;

export interface GitResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** One `git` invocation. Injected so a refusal can be tested without a binary. */
export type GitExecutor = (args: readonly string[], cwd: string) => GitResult;

export const defaultGitExecutor: GitExecutor = (args, cwd) => {
  try {
    const stdout = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_MAX_BUFFER,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as {
      status?: number | null;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    return {
      status: typeof failure.status === "number" ? failure.status : 1,
      stdout: String(failure.stdout ?? ""),
      stderr: String(failure.stderr ?? failure.message ?? ""),
    };
  }
};

export type GitWorktreeFailure =
  | "not_a_repository"
  | "dirty_repository"
  | "branch_exists"
  | "worktree_path_exists"
  | "not_a_worktree"
  | "unknown_branch"
  | "command_failed";

/**
 * A refusal, not a crash: settlement records `workspace_worktree_<reason>` with
 * a message a person can act on, and marks it non-retriable because a retry
 * would meet the same dirty repository or the same missing git.
 */
export class GitWorktreeError extends ProviderRunError {
  constructor(
    readonly code: GitWorktreeFailure,
    message: string,
    detail: Record<string, string> = {},
  ) {
    super(`workspace_worktree_${code}`, "non_retriable", {
      reason: code,
      message,
      ...detail,
    });
    this.name = "GitWorktreeError";
    this.message = message;
  }
}

function bounded(value: string, limit = 400): string {
  const text = value.trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function failed(
  code: GitWorktreeFailure,
  message: string,
  result: GitResult,
): GitWorktreeError {
  return new GitWorktreeError(code, message, {
    git_status: String(result.status),
    git_stderr: bounded(result.stderr),
  });
}

/**
 * A linked worktree has a `.git` **file** pointing at the main repository's
 * gitdir; an ordinary checkout has a directory. That difference is what lets
 * settlement decide, without a stored flag, whether a completed run's diff is
 * worth capturing.
 */
export function isGitWorktree(path: string): boolean {
  try {
    return lstatSync(join(path, ".git")).isFile();
  } catch {
    return false;
  }
}

export function worktreeBranch(nodeId: string): string {
  if (!SAFE_SEGMENT.test(nodeId)) {
    throw new GitWorktreeError(
      "unknown_branch",
      `Node id "${nodeId}" cannot name a branch.`,
    );
  }
  return `${BRANCH_PREFIX}${nodeId}`;
}

export function assertGitRepository(
  repoPath: string,
  git: GitExecutor = defaultGitExecutor,
): void {
  if (!isAbsolute(repoPath)) {
    throw new GitWorktreeError(
      "not_a_repository",
      `The configured worktree repository is not an absolute path: ${repoPath}`,
    );
  }
  const result = git(["rev-parse", "--absolute-git-dir"], repoPath);
  if (result.status !== 0) {
    throw failed(
      "not_a_repository",
      `${repoPath} is not a git repository, so a node cannot be given a worktree in it.`,
      result,
    );
  }
}

/**
 * A base commit is what the worktree branches from, and a dirty repository would
 * put uncommitted edits on neither side of the diff: the run would report a
 * change and the base would already contain half of it.
 */
export function assertCleanRepository(
  repoPath: string,
  git: GitExecutor = defaultGitExecutor,
): void {
  const result = git(["status", "--porcelain"], repoPath);
  if (result.status !== 0) {
    throw failed(
      "not_a_repository",
      `The worktree repository at ${repoPath} could not be inspected.`,
      result,
    );
  }
  const dirty = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (dirty.length > 0) {
    throw new GitWorktreeError(
      "dirty_repository",
      `The worktree repository at ${repoPath} has ${dirty.length} uncommitted change(s); commit or stash them, because a worktree branched from a dirty base cannot report what the run changed.`,
      { changed_paths: String(dirty.length) },
    );
  }
}

function branchExists(
  repoPath: string,
  branch: string,
  git: GitExecutor,
): boolean {
  return (
    git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], repoPath)
      .status === 0
  );
}

export interface CreateNodeWorktreeInput {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly nodeId: string;
  /** Defaults to the repository's current `HEAD`. */
  readonly baseRef?: string;
  readonly git?: GitExecutor;
}

export interface CreatedWorktree {
  readonly path: string;
  readonly branch: string;
  /** The commit the branch was cut from, recorded for the diff summary. */
  readonly baseCommit: string;
}

function baseRecordPath(worktreePath: string): string {
  return join(dirname(worktreePath), BASE_RECORD);
}

/** The commit a worktree branched from, or null when no record was written. */
export function readBaseCommit(worktreePath: string): string | null {
  try {
    const value = readFileSync(baseRecordPath(worktreePath), "utf8").trim();
    return /^[0-9a-f]{7,64}$/u.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Creates the node's worktree on `wg/<node-id>`.
 *
 * Every precondition is checked before `git worktree add` runs, because the
 * command creates a branch and a directory at once and a half-done creation is
 * harder to explain than a refusal.
 */
export function createNodeWorktree(
  input: CreateNodeWorktreeInput,
): CreatedWorktree {
  const git = input.git ?? defaultGitExecutor;
  const repoPath = resolve(input.repoPath);
  const worktreePath = resolve(input.worktreePath);
  const branch = worktreeBranch(input.nodeId);
  if (!isAbsolute(input.worktreePath)) {
    throw new GitWorktreeError(
      "worktree_path_exists",
      `The worktree path must be absolute: ${input.worktreePath}`,
    );
  }
  // Compared canonically: two spellings of one directory (a short name, a different
  // case) must not slip past the guard that keeps a worktree off the repository.
  if (canonicalPath(worktreePath) === canonicalPath(repoPath)) {
    throw new GitWorktreeError(
      "worktree_path_exists",
      "The worktree path cannot be the repository itself.",
    );
  }
  assertGitRepository(repoPath, git);
  assertCleanRepository(repoPath, git);
  if (existsSync(worktreePath)) {
    throw new GitWorktreeError(
      "worktree_path_exists",
      `A workspace already exists at ${worktreePath}; a new worktree would overwrite it.`,
    );
  }
  if (branchExists(repoPath, branch, git)) {
    throw new GitWorktreeError(
      "branch_exists",
      `Branch ${branch} already exists; delete or rename it before the node runs again.`,
      { branch },
    );
  }
  const head = git(["rev-parse", "HEAD"], repoPath);
  if (head.status !== 0) {
    throw failed(
      "command_failed",
      "The repository has no HEAD to branch from.",
      head,
    );
  }
  const baseCommit = head.stdout.trim();
  const baseRef = input.baseRef ?? baseCommit;
  mkdirSync(dirname(worktreePath), { recursive: true, mode: 0o700 });
  const added = git(
    ["worktree", "add", "--no-track", "-b", branch, worktreePath, baseRef],
    repoPath,
  );
  if (added.status !== 0) {
    throw failed(
      "command_failed",
      `git worktree add failed, so no worktree was created at ${worktreePath}.`,
      added,
    );
  }
  // Written after the worktree exists and before any provider runs, so a diff
  // captured at settlement compares against the commit the branch was cut from.
  writeFileSync(baseRecordPath(worktreePath), `${baseCommit}\n`, {
    mode: 0o600,
  });
  return { path: worktreePath, branch, baseCommit };
}

export interface DiffSummaryInput {
  readonly worktreePath: string;
  /** Defaults to the recorded base, then `HEAD` when nothing was recorded. */
  readonly baseRef?: string;
  readonly maxBytes?: number;
  readonly git?: GitExecutor;
}

export interface DiffSummary {
  readonly text: string;
  readonly filesChanged: number;
  readonly base: string;
}

function countFromShortstat(shortstat: string): number {
  const match = /(\d+) files? changed/u.exec(shortstat);
  return match === null ? 0 : Number(match[1]);
}

/**
 * The change a run produced, as a bounded markdown summary.
 *
 * `git add --intent-to-add` is what makes a brand-new file appear in `git diff`
 * at all; without it every file a run created would be invisible and a large
 * change would summarize as an empty one. The index is reset in `finally`, so
 * capturing a diff leaves the worktree exactly as the run left it.
 *
 * `artifacts/` is excluded: the summary itself is written there, and a run's
 * reports are deliverables rather than code the diff exists to review.
 */
export function captureDiffSummary(input: DiffSummaryInput): DiffSummary {
  const git = input.git ?? defaultGitExecutor;
  const maxBytes = input.maxBytes ?? DIFF_SUMMARY_MAX_BYTES;
  const worktreePath = resolve(input.worktreePath);
  const base = input.baseRef ?? readBaseCommit(worktreePath) ?? "HEAD";
  const pathspec = ["--", ".", `:(exclude)${ARTIFACTS_DIR}`];
  let intentAdded = false;
  try {
    const added = git(
      ["add", "--all", "--intent-to-add", "--", "."],
      worktreePath,
    );
    intentAdded = added.status === 0;
    const shortstat = git(
      ["diff", "--shortstat", "--no-color", base, ...pathspec],
      worktreePath,
    );
    const stat = git(
      ["diff", "--stat", "--no-color", base, ...pathspec],
      worktreePath,
    );
    if (stat.status !== 0) {
      throw failed(
        "command_failed",
        `git diff failed in ${worktreePath}, so no diff summary could be captured.`,
        stat,
      );
    }
    const filesChanged = countFromShortstat(shortstat.stdout);
    const body = stat.stdout.trim() === "" ? "" : stat.stdout.trimEnd();
    const header = [
      "# Diff summary",
      "",
      `- base: ${base}`,
      `- files changed: ${filesChanged}`,
      intentAdded
        ? "- untracked files: included (intent-to-add)"
        : "- untracked files: not included (the index refused an intent-to-add)",
      "",
      "## Files",
      "",
      body === "" ? `No changes against ${base}.` : body,
      "",
    ].join("\n");
    const text =
      Buffer.byteLength(header, "utf8") > maxBytes
        ? `${header.slice(0, maxBytes)}\n\n_(clipped at ${maxBytes} bytes)_\n`
        : header;
    return { text, filesChanged, base };
  } finally {
    if (intentAdded) {
      // Leaving the intent-to-add entries behind would make the next capture
      // compare against a staged index that no person created.
      git(["reset", "--quiet", "--", "."], worktreePath);
    }
  }
}

export interface WorktreeEntry {
  readonly path: string;
  readonly branch: string | null;
  readonly prunable: boolean;
}

/** Parses `git worktree list --porcelain` into the entries a caller can act on. */
export function listWorktrees(
  repoPath: string,
  git: GitExecutor = defaultGitExecutor,
): WorktreeEntry[] {
  const result = git(["worktree", "list", "--porcelain"], repoPath);
  if (result.status !== 0) {
    throw failed(
      "not_a_repository",
      `Could not list worktrees of ${repoPath}.`,
      result,
    );
  }
  const entries: WorktreeEntry[] = [];
  let path: string | null = null;
  let branch: string | null = null;
  let prunable = false;
  const flush = (): void => {
    if (path !== null) entries.push({ path, branch, prunable });
    path = null;
    branch = null;
    prunable = false;
  };
  for (const line of result.stdout.split("\n")) {
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length);
      branch = ref.startsWith("refs/heads/")
        ? ref.slice("refs/heads/".length)
        : ref;
    }
    // Newer git appends why: `prunable gitdir file points to non-existent
    // location`. The entry is prunable either way.
    else if (line === "prunable" || line.startsWith("prunable ")) {
      prunable = true;
    }
  }
  flush();
  return entries;
}

/**
 * One directory's canonical spelling, for comparing two paths.
 *
 * Windows hands out 8.3 short names from its own environment variables
 * (`C:\Users\RUNNER~1\…`) while git prints the long form of the same directory,
 * so comparing the two spellings says "different" about one path. The filesystem
 * is the only thing that knows which spelling it is; a path that no longer exists
 * keeps its resolved form, because a stale worktree entry still has to compare.
 */
function canonicalPath(path: string): string {
  const resolved = resolve(path);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export interface RemoveWorktreeInput {
  readonly repoPath: string;
  readonly worktreePath: string;
  /**
   * `git worktree remove` refuses a worktree with uncommitted changes. Forcing
   * it is a person's decision, so the default is to refuse and name the fact.
   */
  readonly force?: boolean;
  readonly git?: GitExecutor;
}

/**
 * Removes one node's worktree, and only that worktree.
 *
 * The path must be one `git worktree list` reports: a cleanup that removed an
 * arbitrary directory because it looked like a workspace would be a delete
 * primitive wearing a cleanup name. The branch is kept — it holds the commits
 * the run made, and losing them to a cleanup would invert the point of the
 * isolation.
 */
export function removeNodeWorktree(input: RemoveWorktreeInput): WorktreeEntry {
  const git = input.git ?? defaultGitExecutor;
  const repoPath = resolve(input.repoPath);
  const requested = resolve(input.worktreePath);
  const worktreePath = canonicalPath(requested);
  assertGitRepository(repoPath, git);
  const entry = listWorktrees(repoPath, git).find(
    (candidate) => canonicalPath(candidate.path) === worktreePath,
  );
  if (entry === undefined) {
    throw new GitWorktreeError(
      "not_a_worktree",
      `${worktreePath} is not a worktree of ${repoPath}; nothing was removed.`,
      { path: worktreePath },
    );
  }
  const args = ["worktree", "remove"];
  if (input.force === true) args.push("--force");
  args.push(worktreePath);
  const removed = git(args, repoPath);
  if (removed.status !== 0) {
    throw failed(
      "command_failed",
      `git worktree remove refused ${worktreePath}; a dirty worktree needs the diff summary kept or a forced removal.`,
      removed,
    );
  }
  // The bookkeeping git keeps under the main gitdir outlives the directory, and
  // a stale entry makes a later `worktree add` on the same branch confusing.
  git(["worktree", "prune"], repoPath);
  rmSync(baseRecordPath(worktreePath), { force: true });
  return entry;
}

export interface PruneInput {
  readonly repoPath: string;
  readonly dryRun: boolean;
  /** Only branches under this prefix are candidates; defaults to `wg/`. */
  readonly branchPrefix?: string;
  readonly git?: GitExecutor;
}

export interface PruneReport {
  readonly removed: readonly WorktreeEntry[];
  readonly kept: readonly WorktreeEntry[];
  readonly dryRun: boolean;
}

/**
 * Removes this system's own worktrees, by branch prefix.
 *
 * Two kinds qualify: an entry git already calls prunable (its directory is
 * gone), and a live `wg/<node-id>` worktree. A worktree whose branch is outside
 * the prefix is kept and reported, because a person's own checkout is not this
 * command's to delete.
 */
export function pruneWorktrees(input: PruneInput): PruneReport {
  const git = input.git ?? defaultGitExecutor;
  const repoPath = resolve(input.repoPath);
  const prefix = input.branchPrefix ?? BRANCH_PREFIX;
  if (!SAFE_BRANCH.test(prefix)) {
    throw new GitWorktreeError(
      "unknown_branch",
      `Branch prefix "${prefix}" is not a safe ref prefix.`,
    );
  }
  assertGitRepository(repoPath, git);
  const removed: WorktreeEntry[] = [];
  const kept: WorktreeEntry[] = [];
  for (const entry of listWorktrees(repoPath, git)) {
    const owned =
      entry.branch !== null &&
      entry.branch.startsWith(prefix) &&
      !entry.prunable;
    if (!entry.prunable && !owned) {
      kept.push(entry);
      continue;
    }
    if (input.dryRun) {
      removed.push(entry);
      continue;
    }
    if (entry.prunable) {
      // `prune` is the only command that can clear an entry whose directory is
      // already gone; `remove` needs a path to remove.
      git(["worktree", "prune"], repoPath);
      removed.push(entry);
      continue;
    }
    const result = git(["worktree", "remove", "--force", entry.path], repoPath);
    if (result.status !== 0) {
      kept.push(entry);
      continue;
    }
    git(["worktree", "prune"], repoPath);
    rmSync(baseRecordPath(entry.path), { force: true });
    removed.push(entry);
  }
  return { removed, kept, dryRun: input.dryRun };
}
