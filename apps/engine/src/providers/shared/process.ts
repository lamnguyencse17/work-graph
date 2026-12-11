import { ProviderRunError } from "../../runtime/provider";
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

export function signalGroup(
  child: SignalableChild,
  signal: NodeJS.Signals,
): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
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
