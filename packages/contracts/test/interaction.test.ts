import { describe, expect, it } from "vitest";
import { interactionSchema } from "../src/interaction";

function validInteraction(): Record<string, unknown> {
  return {
    id: "i_01",
    node_id: "n_01",
    run_id: 42,
    type: "question",
    status: "waiting",
    request: {
      title: "Choose a database",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: ["sqlite", "postgres"],
      context: { node: "n_01" },
    },
    response: null,
    created_at: "2026-11-28T10:00:00.000Z",
    answered_at: null,
  };
}

function answeredQuestion(): Record<string, unknown> {
  return {
    ...validInteraction(),
    status: "answered",
    response: {
      answer: "sqlite",
      approved: null,
      note: null,
      responded_by: "human_local",
    },
    answered_at: "2026-11-28T10:05:00.000Z",
  };
}

function approvedInteraction(): Record<string, unknown> {
  return {
    ...validInteraction(),
    type: "approval",
    status: "approved",
    request: {
      title: "Approve the implementation",
      prompt: "Is the evidence sufficient?",
      options: ["approve", "reject"],
      context: {},
    },
    response: {
      answer: null,
      approved: true,
      note: "Evidence is sufficient.",
      responded_by: "human_local",
    },
    answered_at: "2026-11-28T10:05:00.000Z",
    approver_kind: "human",
    approver_run_id: null,
    approver_node_id: null,
  };
}

function reviewerRunApproval(): Record<string, unknown> {
  return {
    ...approvedInteraction(),
    approver_kind: "reviewer_run",
    approver_run_id: 43,
    approver_node_id: "n_reviewer",
  };
}

function staleApproval(): Record<string, unknown> {
  return {
    ...approvedInteraction(),
    status: "stale",
    stale_at: "2026-11-28T10:20:00.000Z",
    stale_reason: "The upstream result was reopened after approval.",
  };
}

function issuePaths(payload: unknown): string[] {
  const parsed = interactionSchema.safeParse(payload);

  if (parsed.success) {
    return [];
  }

  return parsed.error.issues.map((issue) => issue.path.join("."));
}

function expectIssueAt(payload: unknown, path: string): void {
  expect(issuePaths(payload)).toContain(path);
}

describe("interactionSchema", () => {
  it("accepts a waiting question interaction", () => {
    const interaction = interactionSchema.parse(validInteraction());

    expect(interaction.type).toBe("question");
    expect(interaction.status).toBe("waiting");
    expect(interaction.response).toBeNull();
  });

  it("accepts an answered question interaction", () => {
    const interaction = interactionSchema.parse(answeredQuestion());

    expect(interaction.status).toBe("answered");
    expect(interaction.response?.answer).toBe("sqlite");
    expect(interaction.answered_at).toBe("2026-11-28T10:05:00.000Z");
  });

  it("accepts a secret-free context with an environment reference", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Choose a database",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: [],
      context: { api_key_env: "WORK_GRAPH_DATABASE_KEY" },
    };

    expect(interactionSchema.safeParse(payload).success).toBe(true);
  });

  it("accepts an approved approval interaction", () => {
    const interaction = interactionSchema.parse(approvedInteraction());

    expect(interaction.status).toBe("approved");
    expect(interaction.response?.approved).toBe(true);
    expect(interaction.approver_kind).toBe("human");
  });

  it("accepts a rejected approval interaction", () => {
    const payload = {
      ...approvedInteraction(),
      status: "rejected",
      response: {
        answer: null,
        approved: false,
        note: "Evidence is incomplete.",
        responded_by: "human_local",
      },
    };

    const interaction = interactionSchema.parse(payload);

    expect(interaction.status).toBe("rejected");
    expect(interaction.response?.approved).toBe(false);
  });

  it("accepts a reviewer_run approver on a different run and node", () => {
    const interaction = interactionSchema.parse(reviewerRunApproval());

    expect(interaction.approver_kind).toBe("reviewer_run");
    expect(interaction.approver_run_id).toBe(43);
    expect(interaction.approver_node_id).toBe("n_reviewer");
  });

  it("rejects a reviewer_run approver without an approver node id", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_run",
      approver_run_id: 43,
      approver_node_id: null,
    };

    expectIssueAt(payload, "approver_node_id");
  });

  it("rejects a reviewer_run approver bound to the interaction node", () => {
    const payload = { ...reviewerRunApproval(), approver_node_id: "n_01" };

    expectIssueAt(payload, "approver_node_id");
  });

  it("accepts a reviewer_node approver", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_node",
      approver_run_id: null,
      approver_node_id: "n_reviewer",
    };

    const interaction = interactionSchema.parse(payload);

    expect(interaction.approver_kind).toBe("reviewer_node");
    expect(interaction.approver_node_id).toBe("n_reviewer");
  });

  it("rejects an unknown interaction type", () => {
    const payload = { ...validInteraction(), type: "notification" };

    expect(interactionSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown interaction status", () => {
    const payload = { ...validInteraction(), status: "pending" };

    expect(interactionSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an interaction without a run binding", () => {
    const payload = validInteraction();
    delete payload.run_id;

    expect(interactionSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown interaction field", () => {
    const payload = { ...validInteraction(), unexpected_field: true };

    expect(interactionSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a secret-like request context key", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Choose a database",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: [],
      context: { api_key: "sk-live-secret" },
    };

    expectIssueAt(payload, "request.context.api_key");
  });

  it("rejects a nested secret-like request context key", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Choose a database",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: [],
      context: { broker: { access_token: "abc123" } },
    };

    expectIssueAt(payload, "request.context.broker.access_token");
  });

  it("rejects a request context that is not an object", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Choose a database",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: [],
      context: ["sqlite"],
    };

    expectIssueAt(payload, "request.context");
  });

  it("rejects a request context that contains a non-JSON value", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Choose a database",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: [],
      context: { payload: Number.NaN },
    };

    expectIssueAt(payload, "request.context.payload");
  });

  it("rejects an empty responded_by value", () => {
    const payload = answeredQuestion();
    payload.response = {
      answer: "sqlite",
      approved: null,
      note: null,
      responded_by: "",
    };

    expectIssueAt(payload, "response.responded_by");
  });

  it("rejects a non-positive approver_run_id", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_run",
      approver_run_id: 0,
    };

    expectIssueAt(payload, "approver_run_id");
  });

  it("rejects a waiting interaction that already carries a response", () => {
    const payload = {
      ...validInteraction(),
      response: {
        answer: "sqlite",
        approved: null,
        note: null,
        responded_by: "human_local",
      },
    };

    expectIssueAt(payload, "response");
  });

  it("rejects a waiting interaction that already has answered_at", () => {
    const payload = {
      ...validInteraction(),
      answered_at: "2026-11-28T10:05:00.000Z",
    };

    expectIssueAt(payload, "answered_at");
  });

  it("rejects a waiting interaction that names an approver", () => {
    const payload = { ...validInteraction(), approver_kind: "human" };

    expectIssueAt(payload, "approver_kind");
  });

  it("rejects an expired interaction that names an approver run", () => {
    const payload = {
      ...validInteraction(),
      status: "expired",
      approver_run_id: 43,
    };

    expectIssueAt(payload, "approver_run_id");
  });

  it("rejects a cancelled interaction that names an approver node", () => {
    const payload = {
      ...validInteraction(),
      status: "cancelled",
      approver_node_id: "n_reviewer",
    };

    expectIssueAt(payload, "approver_node_id");
  });

  it("rejects an answered approval interaction", () => {
    const payload = { ...answeredQuestion(), type: "approval" };

    expectIssueAt(payload, "type");
  });

  it("rejects an answered interaction without a response", () => {
    const payload = { ...answeredQuestion(), response: null };

    expectIssueAt(payload, "response");
  });

  it("rejects an answered interaction with an empty answer", () => {
    const payload = answeredQuestion();
    payload.response = {
      answer: "",
      approved: null,
      note: null,
      responded_by: "human_local",
    };

    expectIssueAt(payload, "response.answer");
  });

  it("rejects an answered interaction with an approval verdict", () => {
    const payload = answeredQuestion();
    payload.response = {
      answer: "sqlite",
      approved: true,
      note: null,
      responded_by: "human_local",
    };

    expectIssueAt(payload, "response.approved");
  });

  it("rejects an answered interaction without answered_at", () => {
    const payload = { ...answeredQuestion(), answered_at: null };

    expectIssueAt(payload, "answered_at");
  });

  it("rejects an answered interaction without responded_by", () => {
    const payload = answeredQuestion();
    payload.response = {
      answer: "sqlite",
      approved: null,
      note: null,
      responded_by: null,
    };

    expectIssueAt(payload, "response.responded_by");
  });

  it("rejects an approved interaction that is not an approval type", () => {
    const payload = { ...approvedInteraction(), type: "question" };

    expectIssueAt(payload, "type");
  });

  it("rejects an approved interaction without a response", () => {
    const payload = { ...approvedInteraction(), response: null };

    expectIssueAt(payload, "response");
  });

  it("rejects approved status with a false approval verdict", () => {
    const payload = approvedInteraction();
    payload.response = {
      answer: null,
      approved: false,
      note: null,
      responded_by: "human_local",
    };

    expectIssueAt(payload, "response.approved");
  });

  it("rejects a rejected status with a true approval verdict", () => {
    const payload = {
      ...approvedInteraction(),
      status: "rejected",
      response: {
        answer: null,
        approved: true,
        note: null,
        responded_by: "human_local",
      },
    };

    expectIssueAt(payload, "response.approved");
  });

  it("rejects an approved interaction without answered_at", () => {
    const payload = { ...approvedInteraction(), answered_at: null };

    expectIssueAt(payload, "answered_at");
  });

  it("rejects an approved interaction without responded_by", () => {
    const payload = approvedInteraction();
    payload.response = {
      answer: null,
      approved: true,
      note: null,
      responded_by: null,
    };

    expectIssueAt(payload, "response.responded_by");
  });

  it("rejects an approved interaction without an approver kind", () => {
    const payload = { ...approvedInteraction(), approver_kind: null };

    expectIssueAt(payload, "approver_kind");
  });

  it("rejects a reviewer_run approver without an approver run id", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_run",
      approver_run_id: null,
    };

    expectIssueAt(payload, "approver_run_id");
  });

  it("rejects a reviewer_run approver bound to the answering run", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_run",
      approver_run_id: 42,
    };

    expectIssueAt(payload, "approver_run_id");
  });

  it("rejects a reviewer_node approver without an approver node id", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_node",
      approver_node_id: null,
    };

    expectIssueAt(payload, "approver_node_id");
  });

  it("rejects a human approver bound to a run", () => {
    const payload = { ...approvedInteraction(), approver_run_id: 43 };

    expectIssueAt(payload, "approver_run_id");
  });

  it("rejects a human approver bound to a node", () => {
    const payload = {
      ...approvedInteraction(),
      approver_node_id: "n_reviewer",
    };

    expectIssueAt(payload, "approver_node_id");
  });

  it("accepts a stale approval that keeps its verdict, timestamp, and approver", () => {
    const interaction = interactionSchema.parse(staleApproval());

    expect(interaction.status).toBe("stale");
    expect(interaction.type).toBe("approval");
    expect(interaction.response?.approved).toBe(true);
    expect(interaction.response?.responded_by).toBe("human_local");
    expect(interaction.answered_at).toBe("2026-11-28T10:05:00.000Z");
    expect(interaction.approver_kind).toBe("human");
    expect(interaction.stale_at).toBe("2026-11-28T10:20:00.000Z");
    expect(interaction.stale_reason).toBe(
      "The upstream result was reopened after approval.",
    );
  });

  it("accepts a stale approval that retains a false verdict", () => {
    const payload = {
      ...staleApproval(),
      response: {
        answer: null,
        approved: false,
        note: "Evidence was incomplete.",
        responded_by: "human_local",
      },
    };

    const interaction = interactionSchema.parse(payload);

    expect(interaction.status).toBe("stale");
    expect(interaction.response?.approved).toBe(false);
  });

  it("accepts a stale approval resolved by a reviewer node on another node", () => {
    const payload = {
      ...staleApproval(),
      approver_kind: "reviewer_node",
      approver_run_id: null,
      approver_node_id: "n_reviewer",
    };

    const interaction = interactionSchema.parse(payload);

    expect(interaction.status).toBe("stale");
    expect(interaction.approver_node_id).toBe("n_reviewer");
  });

  it("rejects a stale interaction without stale_at", () => {
    const payload = { ...staleApproval(), stale_at: null };

    expectIssueAt(payload, "stale_at");
  });

  it("rejects a stale interaction without stale_reason", () => {
    const payload = { ...staleApproval(), stale_reason: null };

    expectIssueAt(payload, "stale_reason");
  });

  it("rejects a stale interaction with a blank stale_reason", () => {
    const payload = { ...staleApproval(), stale_reason: "   " };

    expectIssueAt(payload, "stale_reason");
  });

  it("rejects a stale interaction that is not an approval", () => {
    const payload = { ...staleApproval(), type: "question" };

    expectIssueAt(payload, "type");
  });

  it("rejects a stale interaction without a response", () => {
    const payload = { ...staleApproval(), response: null };

    expectIssueAt(payload, "response");
  });

  it("rejects a stale interaction without a boolean verdict", () => {
    const payload = staleApproval();
    payload.response = {
      answer: null,
      approved: null,
      note: null,
      responded_by: "human_local",
    };

    expectIssueAt(payload, "response.approved");
  });

  it("rejects a stale interaction without responded_by", () => {
    const payload = staleApproval();
    payload.response = {
      answer: null,
      approved: true,
      note: null,
      responded_by: null,
    };

    expectIssueAt(payload, "response.responded_by");
  });

  it("rejects a stale interaction without answered_at", () => {
    const payload = { ...staleApproval(), answered_at: null };

    expectIssueAt(payload, "answered_at");
  });

  it("rejects a stale interaction without an approver", () => {
    const payload = { ...staleApproval(), approver_kind: null };

    expectIssueAt(payload, "approver_kind");
  });

  it("rejects a stale approval without a valid approver binding", () => {
    const payload = {
      ...staleApproval(),
      approver_kind: "reviewer_run",
      approver_run_id: 42,
    };

    expectIssueAt(payload, "approver_run_id");
  });

  it("rejects stale_at on an interaction that is not stale", () => {
    const payload = {
      ...approvedInteraction(),
      stale_at: staleApproval().stale_at,
    };

    expectIssueAt(payload, "stale_at");
  });

  it("rejects stale_reason on an interaction that is not stale", () => {
    const payload = {
      ...validInteraction(),
      stale_reason: staleApproval().stale_reason,
    };

    expectIssueAt(payload, "stale_reason");
  });

  it("rejects a reviewer_node approver bound to the interaction node", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_node",
      approver_run_id: null,
      approver_node_id: "n_01",
    };

    expectIssueAt(payload, "approver_node_id");
  });

  it("rejects a reviewer_node approver bound to a run", () => {
    const payload = {
      ...approvedInteraction(),
      approver_kind: "reviewer_node",
      approver_run_id: 43,
      approver_node_id: "n_reviewer",
    };

    expectIssueAt(payload, "approver_run_id");
  });

  it("rejects a rejected approval whose reviewer_run approver names its own node", () => {
    const payload = {
      ...reviewerRunApproval(),
      status: "rejected",
      approver_node_id: "n_01",
      response: {
        answer: null,
        approved: false,
        note: null,
        responded_by: "human_local",
      },
    };

    expectIssueAt(payload, "approver_node_id");
  });

  it("rejects a stale approval whose reviewer_node approver names its own node", () => {
    const payload = {
      ...staleApproval(),
      approver_kind: "reviewer_node",
      approver_run_id: null,
      approver_node_id: "n_01",
    };

    expectIssueAt(payload, "approver_node_id");
  });

  it("rejects a credential value in the request title", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Use sk-live-abcdefghijklmnop1234 for the import",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: [],
      context: {},
    };

    expectIssueAt(payload, "request.title");
  });

  it("rejects a credential value in the request prompt", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Choose a database",
      prompt: "Will ghp_abcdefghijklmnop1234 reach the migration?",
      options: [],
      context: {},
    };

    expectIssueAt(payload, "request.prompt");
  });

  it("rejects a credential value in a request option", () => {
    const payload = validInteraction();
    payload.request = {
      title: "Choose a database",
      prompt: "Should graph state live in SQLite or Postgres?",
      options: ["sqlite", "AKIAIOSFODNN7EXAMPLE"],
      context: {},
    };

    expectIssueAt(payload, "request.options.1");
  });

  it("rejects a credential value in a stale_reason", () => {
    const payload = {
      ...staleApproval(),
      stale_reason: `Approval invalidated after the ${"AKIA" + "IOSFODNN7EXAMPLE"} credential leaked.`,
    };

    expectIssueAt(payload, "stale_reason");
  });

  it("accepts a stale_reason that names credentials without carrying one", () => {
    const payload = {
      ...staleApproval(),
      stale_reason:
        "The upstream result was reopened; rotate the API key separately.",
    };

    expect(interactionSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects a credential value in an answered response answer", () => {
    const payload = answeredQuestion();
    payload.response = {
      answer: "Bearer abcdefghijklmnop1234",
      approved: null,
      note: null,
      responded_by: "human_local",
    };

    expectIssueAt(payload, "response.answer");
  });

  it("rejects a credential value in a response note", () => {
    const payload = approvedInteraction();
    payload.response = {
      answer: null,
      approved: true,
      note: `Pasted ${["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ")} by mistake.`,
      responded_by: "human_local",
    };

    expectIssueAt(payload, "response.note");
  });

  it("accepts free text that names credentials without carrying one", () => {
    const payload = {
      ...approvedInteraction(),
      request: {
        title: "Rotate the exposed API key before the next run",
        prompt: "Is the token budget still safe for this provider?",
        options: ["rotate", "defer"],
        context: { note: "secrets live in the environment, never in prompts" },
      },
      response: {
        answer: null,
        approved: true,
        note: "Token usage looks fine; no credential was shared.",
        responded_by: "human_local",
      },
    };

    expect(interactionSchema.safeParse(payload).success).toBe(true);
  });
});
