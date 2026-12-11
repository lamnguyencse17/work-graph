/**
 * The live stack's addresses. Separate ports from the deterministic suite so a
 * live run and an ordinary one can never share a server, and the same scratch
 * data root because the seed owns the reset either way.
 */
export const liveEnginePort = 4427;
export const liveWebPort = 4428;

export const liveEngineUrl = `http://127.0.0.1:${liveEnginePort}`;
export const liveWebUrl = `http://127.0.0.1:${liveWebPort}`;
