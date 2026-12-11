import { ApiError } from "./api";

/**
 * What a person can be told about a failed call. `message` is the engine's own
 * sentence; `issues` restates the structured list it sent beside it. Nothing
 * here composes a new cause.
 */
export interface ErrorReport {
  message: string;
  issues: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function describeIssue(issue: unknown): string | null {
  if (!isRecord(issue)) return null;
  // A run refusal names the resolution level that was empty.
  if (typeof issue.reason === "string") {
    return typeof issue.level === "string"
      ? `${issue.level}: ${issue.reason}`
      : issue.reason;
  }
  if (typeof issue.message === "string") {
    const path = Array.isArray(issue.path)
      ? issue.path.map(String).join(".")
      : typeof issue.path === "string"
        ? issue.path
        : "";
    return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
  }
  return null;
}

function issueLines(details: unknown): string[] {
  if (!isRecord(details) || !Array.isArray(details.issues)) return [];
  return details.issues
    .map(describeIssue)
    .filter((line): line is string => line !== null);
}

export function describeError(error: unknown): ErrorReport {
  if (error instanceof ApiError) {
    return { message: error.message, issues: issueLines(error.details) };
  }
  return {
    message: error instanceof Error ? error.message : "The request failed.",
    issues: [],
  };
}

export interface ProfileUseCounts {
  board_count: number;
  stage_count: number;
  node_count: number;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

/**
 * The counts a `PROFILE_IN_USE` refusal carries, when it carries them. A run
 * alone can block deletion, in which case every count is zero and the message
 * says why rather than reporting a count of nothing.
 */
export function profileUseCounts(error: unknown): ProfileUseCounts | null {
  if (!(error instanceof ApiError) || error.code !== "PROFILE_IN_USE") {
    return null;
  }
  if (!isRecord(error.details)) return null;
  const boards = count(error.details.board_count);
  const stages = count(error.details.stage_count);
  const nodes = count(error.details.node_count);
  if (boards === null || stages === null || nodes === null) return null;
  return { board_count: boards, stage_count: stages, node_count: nodes };
}
