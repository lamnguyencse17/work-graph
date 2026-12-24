import { ProviderRunError } from "../../runtime/provider";
import { spawnSync } from "node:child_process";
import type { Readable } from "node:stream";

/**
 * The child-process facts two adapters must agree on. Both providers spawn a
 * provider CLI, frame its stdout as newline-delimited records, and have to kill
 * a process group without leaving an orphan; written twice, that agreement
 * drifts - and it already had, with one adapter awaiting its own termination
 * and the other firing it and forgetting.
 *
 * Only the pieces that are the same fact for both live here. How an adapter
 * escalates from a provider's own cancellation to a signal stays with the
 * adapter, because that ordering is provider-specific.
 */

export interface CloseResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** Whatever can be signalled as a group: `pid` is only absent before spawn. */
export interface SignalableChild {
  // `ChildProcess.pid` is `number | undefined`, and the repo compiles with
  // exactOptionalPropertyTypes, so the optional marker has to admit undefined.
  readonly pid?: number | undefined;
  kill(signal: NodeJS.Signals): boolean;
}

/**
 * Ends a Windows process and everything it started.
 *
 * Windows has no signals and no process group to signal: the child of a spawned
 * command is a separate process with its own lifetime, and terminating only the
 * one we hold leaves the provider CLI — and anything the CLI started — running
 * with the pipes we are waiting to close. That is a hang, not a cleanup detail,
 * so the tree is what gets ended. `cmd`-shim launches make this the common case:
 * the process we hold is the shell, not the CLI.
 */
function killWindowsTree(pid: number): boolean {
  try {
    const result = spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return result.status === 0;
  } catch {
    // taskkill is absent only on an unusual Windows install.
    return false;
  }
}

export function signalGroup(
  child: SignalableChild,
  signal: NodeJS.Signals,
): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    // There is nothing graceful to ask for: a console child has no SIGTERM to
    // handle, so both signals end the tree. The handle is the fallback for a
    // machine with no taskkill, where only the process we hold can be ended.
    if (!killWindowsTree(child.pid)) {
      try {
        // Windows maps this to TerminateProcess on the one process we hold.
        child.kill("SIGKILL");
      } catch {
        // The child may have closed between the check and the kill.
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The process may have closed between the liveness check and the signal.
  }
}

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const timer = setTimeout(resolveDelay, milliseconds);
    timer.unref();
  });
}

/** SIGTERM, a grace period, then SIGKILL; never waits past a second grace. */
export async function terminateChild(
  child: SignalableChild,
  closed: Promise<CloseResult>,
  isClosed: () => boolean,
  graceMs: number,
): Promise<void> {
  if (isClosed()) return;
  signalGroup(child, "SIGTERM");
  await Promise.race([closed, delay(graceMs)]);
  if (isClosed()) return;
  signalGroup(child, "SIGKILL");
  await Promise.race([closed, delay(graceMs)]);
}

/**
 * Newline framing with a byte bound on the partial line as well as on each
 * completed one, so a provider that never sends a newline cannot grow the
 * buffer without limit.
 */
export async function* boundedLines(
  stream: Readable,
  limitBytes: number,
): AsyncGenerator<string> {
  let pending = Buffer.alloc(0);
  for await (const chunk of stream) {
    pending = Buffer.concat([pending, chunk as Buffer]);
    let newline = pending.indexOf(0x0a);
    while (newline >= 0) {
      const line = pending.subarray(0, newline);
      if (line.length > limitBytes) {
        throw new ProviderRunError("invalid_provider_stream", "non_retriable");
      }
      yield line.toString("utf8");
      pending = pending.subarray(newline + 1);
      newline = pending.indexOf(0x0a);
    }
    if (pending.length > limitBytes) {
      throw new ProviderRunError("invalid_provider_stream", "non_retriable");
    }
  }
  if (pending.length > 0) {
    if (pending.length > limitBytes) {
      throw new ProviderRunError("invalid_provider_stream", "non_retriable");
    }
    yield pending.toString("utf8");
  }
}
