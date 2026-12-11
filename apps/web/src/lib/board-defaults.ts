import type { BoardGraph } from "./types";

export interface BoardDefaults {
  readonly executorProfileId: string | null;
  readonly reviewerProfileId: string | null;
}

/**
 * The board's own fallback profiles, read from a snapshot.
 *
 * The engine sends `board` on every graph, but a rendered snapshot may still be
 * a partial one, so an absent board reads as "no defaults" rather than throwing
 * inside a render. One reader keeps the fallback chain's first layer in one place.
 */
export function boardDefaultsOf(
  graph: BoardGraph | null | undefined,
): BoardDefaults | null {
  const board = graph?.board as Partial<BoardGraph["board"]> | undefined;
  if (board === undefined) return null;
  return {
    executorProfileId: board.default_executor_profile_id ?? null,
    reviewerProfileId: board.default_reviewer_profile_id ?? null,
  };
}
