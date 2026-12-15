/**
 * The live stack's addresses. Separate ports from the deterministic suite so a
 * live run and an ordinary one can never share a server, and the same scratch
 * data root because the seed owns the reset either way.
 */
import { fileURLToPath } from "node:url";

export const liveEnginePort = 4427;
export const liveWebPort = 4428;

/**
 * The live suite's own data root. It is separate from the deterministic
 * suite's: a live run seeds a spent fixture and leaves it behind, and the next
 * `pnpm e2e` must not inherit that state.
 */
export const liveDataRoot = fileURLToPath(
  new URL("../.e2e-live-data", import.meta.url),
);

export const liveEngineUrl = `http://127.0.0.1:${liveEnginePort}`;
export const liveWebUrl = `http://127.0.0.1:${liveWebPort}`;
