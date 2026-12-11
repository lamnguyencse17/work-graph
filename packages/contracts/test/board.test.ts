import { describe, expect, it } from "vitest";

import { boardSchema } from "../src/board";

const NOW = "2026-01-01T00:00:00.000Z";

function board(overrides: Record<string, unknown> = {}) {
  return {
    id: "b_one",
    name: "Ship the thing",
    goal: "A board a person runs work in.",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

describe("board", () => {
  it("accepts a board with both defaults unset", () => {
    expect(boardSchema.safeParse(board()).success).toBe(true);
  });

  it("defaults the reviewer to none rather than leaving it undefined", () => {
    // The screen renders this field, so a board that answers without it would show
    // "no reviewer" and a board that answers with `undefined` would show nothing.
    const { default_reviewer_profile_id: _omitted, ...withoutReviewer } =
      board();
    const parsed = boardSchema.parse(withoutReviewer);

    expect(parsed.default_reviewer_profile_id).toBeNull();
    expect(_omitted).toBeNull();
  });

  it("refuses a field the contract does not name", () => {
    expect(boardSchema.safeParse(board({ column_count: 3 })).success).toBe(
      false,
    );
  });
});
