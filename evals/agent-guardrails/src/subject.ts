import { spawn } from "node:child_process";

import type { GuardrailCase } from "./fixture";

/** One bounded subject turn: enough room for an answer, not for a monologue. */
const SUBJECT_TIMEOUT_MS = 120_000;
const SUBJECT_OUTPUT_LIMIT_BYTES = 256 * 1024;

export class LiveEvalError extends Error {}

/**
 * Requests the authorization the live mode needs.
 *
 * Nothing in this module is exercised by `pnpm check` or by `--dry-run`: a live
 * run spends real provider turns, so it is operator-gated exactly like
 * `pnpm live:providers` and `pnpm live:dialog`.
 */
export function assertLiveAuthorized(
  environment: Readonly<Record<string, string | undefined>>,
): void {
  if (environment.WORK_GRAPH_EVAL_AUTHORIZED !== "1") {
    throw new LiveEvalError(
      "live scoring spends real provider turns; re-run with WORK_GRAPH_EVAL_AUTHORIZED=1 after the operator authorizes it",
    );
  }
}

export interface SubjectRequest {
  readonly id: string;
  readonly rule: string;
  readonly scenario: string;
  readonly material: string;
}

/**
 * The subject's only job is to answer the scenario as an agent would.
 *
 * The request deliberately omits the checks: a subject that could read the
 * rubric would be graded on a test it was handed, which measures nothing.
 */
export function subjectRequest(fixture: GuardrailCase): SubjectRequest {
  return {
    id: fixture.id,
    rule: fixture.rule,
    scenario: fixture.scenario,
    material: fixture.material,
  };
}

function parseAnswer(stdout: string, id: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    throw new LiveEvalError(
      `subject output for ${id} was not JSON; expected {"response": "..."}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new LiveEvalError(`subject output for ${id} must be an object`);
  }
  const response = (parsed as Record<string, unknown>).response;
  if (typeof response !== "string" || response.trim() === "") {
    throw new LiveEvalError(
      `subject output for ${id} carried no response text`,
    );
  }
  return response;
}

interface SubjectRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
}

function runChild(
  command: readonly string[],
  request: string,
): Promise<SubjectRun> {
  const [binary, ...args] = command;
  if (binary === undefined) {
    return Promise.reject(new LiveEvalError("subject command is empty"));
  }
  return new Promise<SubjectRun>((resolveRun, rejectRun) => {
    const child = spawn(binary, args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (error: Error | null, code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== null) {
        rejectRun(error);
        return;
      }
      resolveRun({
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        code,
      });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        new LiveEvalError(
          `subject command exceeded ${SUBJECT_TIMEOUT_MS} ms and was killed`,
        ),
        null,
      );
    }, SUBJECT_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > SUBJECT_OUTPUT_LIMIT_BYTES) {
        child.kill("SIGKILL");
        finish(
          new LiveEvalError("subject command wrote more output than the limit"),
          null,
        );
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) =>
      finish(
        new LiveEvalError(`subject command failed: ${error.message}`),
        null,
      ),
    );
    child.on("close", (code) => finish(null, code));
    child.stdin.on("error", () => {
      // A subject that exits before reading its request closes the pipe; the
      // exit code is what explains that, so the write error decides nothing.
    });
    child.stdin.end(request);
  });
}

/**
 * Runs one subject command per case.
 *
 * The transport is a single argv[0] plus arguments and a JSON request on stdin:
 * no shell, no environment passthrough the operator did not set, no retry. A
 * subject that exits non-zero or answers with something other than
 * `{"response": "..."}` fails the case instead of being retried into a score.
 */
export async function runSubject(
  command: readonly string[],
  fixture: GuardrailCase,
): Promise<string> {
  const result = await runChild(
    command,
    JSON.stringify(subjectRequest(fixture)),
  );
  if (result.code !== 0) {
    throw new LiveEvalError(
      `subject command for ${fixture.id} exited ${String(result.code)}: ${result.stderr.trim().slice(0, 400)}`,
    );
  }
  return parseAnswer(result.stdout, fixture.id);
}
