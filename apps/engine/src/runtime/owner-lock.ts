import {
  closeSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";

export interface OwnerLock {
  /** Whether this process holds the claim. False means another live engine owns it. */
  readonly held: boolean;
  release(): void;
}

interface Claim {
  readonly owner: string;
  readonly pid: number;
}

/**
 * An exclusive claim on one database file, held for the lifetime of the process.
 *
 * Recovery reclaims every lease held by another owner, so "this engine is the only writer
 * of its database" has to be a fact rather than a comment: a second engine reaching
 * recovery while the first is still working would revoke a live run's lease, and the
 * victim's heartbeat would then match nothing. The claim is a file beside the database;
 * a claim whose process is gone is taken over, because surviving a crash is the reason
 * the claim exists.
 */
export function acquireOwnerLock(path: string, owner: string): OwnerLock {
  const write = (): boolean => {
    let descriptor: number;
    try {
      descriptor = openSync(path, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    try {
      writeSync(descriptor, JSON.stringify({ owner, pid: process.pid }));
    } finally {
      closeSync(descriptor);
    }
    return true;
  };

  const release = (): void => {
    const holder = readClaim(path);
    if (holder === null || holder.pid !== process.pid) return;
    try {
      unlinkSync(path);
    } catch {
      // The claim is already gone; releasing it twice is not an error.
    }
  };

  if (write()) return { held: true, release };

  const holder = readClaim(path);
  if (holder !== null && isAlive(holder.pid)) return { held: false, release };

  // Stale: the process that wrote it is gone, which is the case this lock exists to make
  // recoverable. Take the claim over rather than refusing to start.
  try {
    unlinkSync(path);
  } catch {
    return { held: false, release };
  }
  return write() ? { held: true, release } : { held: false, release };
}

function readClaim(path: string): Claim | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as Claim).pid === "number" &&
      typeof (parsed as Claim).owner === "string"
    ) {
      return parsed as Claim;
    }
  } catch {
    // A truncated claim is a claim by a process that died mid-write: treat it as stale.
  }
  return null;
}

function isAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
