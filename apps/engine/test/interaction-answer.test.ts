import { describe, expect, it } from "vitest";
import {
  interactionResolvedEventType,
  InteractionAnswerError,
  resolveAnswerInteraction,
} from "../src/runs/interaction-answer";
import * as ids from "./support/ids";

const NOW = "2026-11-30T00:00:00.000Z";

function waiting(type: "question" | "approval") {
  return {
    id: ids.interactionId("i_1_req"),
    node_id: ids.nodeId("n_1"),
    run_id: ids.runId(1),
    type,
    status: "waiting" as const,
    request: {
      title: "Title",
      prompt: "Prompt",
      options: [],
      context: {},
    },
    response: null,
    answered_at: null,
    approver_kind: null,
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    created_at: NOW,
  };
}

describe("resolveAnswerInteraction", () => {
  it("answers a question and records who answered it", () => {
    const resolved = resolveAnswerInteraction(
      waiting("question"),
      {
        answer: "safe",
        responded_by: "human_lam",
        note: "chose the safe path",
      },
      NOW,
    );

    expect(resolved.status).toBe("answered");
    expect(resolved.response).toMatchObject({
      answer: "safe",
      note: "chose the safe path",
      responded_by: "human_lam",
    });
    expect(resolved.answered_at).toBe(NOW);
    expect(interactionResolvedEventType(resolved)).toBe("interaction.answered");
  });

  it("refuses a question answered with blank text", () => {
    expect(() =>
      resolveAnswerInteraction(
        waiting("question"),
        { answer: "   ", responded_by: "human_lam" },
        NOW,
      ),
    ).toThrow(InteractionAnswerError);
  });

  it("records an approval only from an explicit verdict", () => {
    expect(() =>
      resolveAnswerInteraction(
        waiting("approval"),
        { answer: "looks fine", responded_by: "human_lam" },
        NOW,
      ),
    ).toThrow(InteractionAnswerError);

    const approved = resolveAnswerInteraction(
      waiting("approval"),
      { approved: true, responded_by: "human_lam" },
      NOW,
    );
    expect(approved.status).toBe("approved");
    expect(interactionResolvedEventType(approved)).toBe("interaction.approved");

    const rejected = resolveAnswerInteraction(
      waiting("approval"),
      { approved: false, responded_by: "human_lam", note: "not yet" },
      NOW,
    );
    expect(rejected.status).toBe("rejected");
    expect(interactionResolvedEventType(rejected)).toBe("interaction.rejected");
  });

  it("announces an approval a standing rule gave as its own event", () => {
    // The event is how the history tells a click from a stored permission; an
    // automatic approval recorded as a person's would be a decision nobody made.
    const auto = resolveAnswerInteraction(
      waiting("approval"),
      {
        approved: true,
        responded_by: "board_standing_rule",
        note: "Approved automatically by this board's standing rule: pnpm test",
      },
      NOW,
    );
    expect(auto.status).toBe("approved");
    expect(interactionResolvedEventType(auto)).toBe(
      "interaction.auto_approved",
    );
  });

  it("records which reviewer run approved", () => {
    const resolved = resolveAnswerInteraction(
      waiting("approval"),
      {
        approved: true,
        responded_by: "reviewer_agent",
        approver_kind: "reviewer_run",
        approver_run_id: 7,
        approver_node_id: "n_review",
      },
      NOW,
    );

    expect(resolved.status).toBe("approved");
    expect(resolved.approver_kind).toBe("reviewer_run");
    expect(resolved.approver_run_id).toBe(7);
    expect(resolved.approver_node_id).toBe("n_review");
  });

  it("refuses an approval that names its own run as the approver", () => {
    // `waiting()` is run 1, so naming run 1 would be a run approving itself.
    expect(() =>
      resolveAnswerInteraction(
        waiting("approval"),
        {
          approved: true,
          responded_by: "reviewer_agent",
          approver_kind: "reviewer_run",
          approver_run_id: 1,
          approver_node_id: "n_review",
        },
        NOW,
      ),
    ).toThrow();
  });

  it("refuses a reviewer approval that names no approver run", () => {
    expect(() =>
      resolveAnswerInteraction(
        waiting("approval"),
        {
          approved: true,
          responded_by: "reviewer_agent",
          approver_kind: "reviewer_run",
          approver_node_id: "n_review",
        },
        NOW,
      ),
    ).toThrow();
  });

  it("holds the approval verdict slot on an answered question", () => {
    const resolved = resolveAnswerInteraction(
      waiting("question"),
      { answer: "safe", responded_by: "human_lam" },
      NOW,
    );

    expect(resolved.status === "answered" && resolved.response.approved).toBe(
      null,
    );
  });
});
