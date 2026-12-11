import type { ClaudeChild } from "./provider";

/**
 * The two ways this adapter writes to the child.
 *
 * `writeLine` reports acceptance: `write()` returned true, which in Node means
 * the bytes were buffered, not that the child read them. That is enough for a
 * fire-and-forget line (a prompt, a decline the turn does not wait on).
 *
 * `writeLineAwaited` reports completion. The write callback is the only place an
 * asynchronous `EPIPE` shows up, so an answer the adapter claims to have
 * delivered must be settled by it — otherwise the engine records a verdict the
 * child never read.
 */

export function writeLine(child: ClaudeChild, line: string): boolean {
  if (child.stdin.destroyed || child.stdin.writableEnded) return false;
  try {
    child.stdin.write(`${line}\n`);
    return true;
  } catch {
    // The child may have closed its end between the check and the write.
    return false;
  }
}

export function writeLineAwaited(
  child: ClaudeChild,
  line: string,
): Promise<boolean> {
  if (child.stdin.destroyed || child.stdin.writableEnded) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    try {
      child.stdin.write(`${line}\n`, (error: Error | null | undefined) => {
        // `error` is undefined on a clean write; a callback with an error (an
        // EPIPE, a closed pipe) means the child never read it.
        resolve(error === null || error === undefined);
      });
    } catch {
      resolve(false);
    }
  });
}
