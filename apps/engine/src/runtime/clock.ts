/**
 * The one place the engine reads the wall clock.
 *
 * Everything below this — the supervisor, the run repository, the run commands,
 * the HTTP layer — takes a `Clock` instead of calling `new Date()`. There are two
 * reasons. A caller can hand a run a time that is consistent with the lease it was
 * given, which is what makes a simulation of a hundred seeds deterministic instead
 * of a race against the machine. And the places that do read real time are
 * countable: this file, and whatever a composition root wires to it.
 */
export type Clock = () => string;

/** The real clock. The only implementation that is not a test's. */
export const systemClock: Clock = () => new Date().toISOString();
