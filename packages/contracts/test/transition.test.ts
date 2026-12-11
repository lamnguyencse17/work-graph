import { describe, expect, it } from "vitest";
import {
  transitionEvidenceSchema,
  transitionProposalSchema,
} from "../src/transition";

function validProposal(): Record<string, unknown> {
  return {
    node_id: "n_01",
    run_id: 42,
    proposed_state: "review",
    summary: "Implementation complete; tests pass.",
    evidence: [
      { type: "test", name: "unit", status: "passed" },
      { type: "artifact", id: "a_01" },
    ],
    completed_checks: ["unit", "typecheck"],
    unresolved_risks: [],
    approval_request: null,
  };
}

function evidenceIssuePaths(payload: unknown): string[] {
  const parsed = transitionEvidenceSchema.safeParse(payload);

  if (parsed.success) {
    return [];
  }

  return parsed.error.issues.map((issue) => issue.path.join("."));
}

function expectEvidenceIssueAt(payload: unknown, path: string): void {
  expect(evidenceIssuePaths(payload)).toContain(path);
}

function proposalIssuePaths(payload: unknown): string[] {
  const parsed = transitionProposalSchema.safeParse(payload);

  if (parsed.success) {
    return [];
  }

  return parsed.error.issues.map((issue) => issue.path.join("."));
}

describe("transitionEvidenceSchema", () => {
  it("accepts a passed test evidence entry", () => {
    const evidence = transitionEvidenceSchema.parse({
      type: "test",
      name: "unit",
      status: "passed",
    });

    expect(evidence.type).toBe("test");
    expect(evidence).toMatchObject({ type: "test", status: "passed" });
  });

  it("accepts failed and skipped test evidence entries", () => {
    for (const status of ["failed", "skipped"]) {
      const evidence = transitionEvidenceSchema.parse({
        type: "test",
        name: "unit",
        status,
      });

      expect(evidence).toMatchObject({ type: "test", status });
    }
  });

  it("accepts an artifact evidence entry", () => {
    const evidence = transitionEvidenceSchema.parse({
      type: "artifact",
      id: "a_01",
    });

    expect(evidence).toMatchObject({ type: "artifact", id: "a_01" });
  });

  it("accepts a check evidence entry", () => {
    const evidence = transitionEvidenceSchema.parse({
      type: "check",
      name: "lint",
      status: "passed",
    });

    expect(evidence).toMatchObject({ type: "check", name: "lint" });
  });

  it("accepts a non-empty detail on every evidence type", () => {
    const entries = [
      { type: "test", name: "unit", status: "passed", detail: "42 tests" },
      { type: "artifact", id: "a_01", detail: "diff summary" },
      { type: "check", name: "lint", status: "passed", detail: "eslint clean" },
    ];

    for (const entry of entries) {
      expect(transitionEvidenceSchema.safeParse(entry).success).toBe(true);
    }
  });

  it("rejects type-only test evidence", () => {
    expectEvidenceIssueAt({ type: "test" }, "name");
    expectEvidenceIssueAt({ type: "test" }, "status");
  });

  it("rejects type-only artifact evidence", () => {
    expectEvidenceIssueAt({ type: "artifact" }, "id");
  });

  it("rejects type-only check evidence", () => {
    expectEvidenceIssueAt({ type: "check" }, "name");
    expectEvidenceIssueAt({ type: "check" }, "status");
  });

  it("rejects an unknown evidence type", () => {
    const payload = { type: "benchmark", name: "load", status: "passed" };

    expect(transitionEvidenceSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a test evidence entry with an unsupported status", () => {
    const payload = { type: "test", name: "unit", status: "unknown" };

    expectEvidenceIssueAt(payload, "status");
  });

  it("rejects a check evidence entry without a status", () => {
    const payload = { type: "check", name: "lint" };

    expectEvidenceIssueAt(payload, "status");
  });

  it("rejects an empty test name", () => {
    const payload = { type: "test", name: "", status: "passed" };

    expectEvidenceIssueAt(payload, "name");
  });

  it("rejects empty detail text", () => {
    const entries = [
      { type: "test", name: "unit", status: "passed", detail: "" },
      { type: "artifact", id: "a_01", detail: "" },
      { type: "check", name: "lint", status: "passed", detail: "" },
    ];

    for (const entry of entries) {
      expectEvidenceIssueAt(entry, "detail");
    }
  });

  it("rejects fields that belong to a different evidence type", () => {
    const payload = {
      type: "artifact",
      id: "a_01",
      name: "unit",
      status: "passed",
    };

    expect(transitionEvidenceSchema.safeParse(payload).success).toBe(false);
  });
});

describe("transitionProposalSchema", () => {
  it("accepts a transition proposal with no approval request", () => {
    const proposal = transitionProposalSchema.parse(validProposal());

    expect(proposal.proposed_state).toBe("review");
    expect(proposal.approval_request).toBeNull();
    expect(proposal.evidence).toHaveLength(2);
  });

  it("accepts a transition proposal with an approval request", () => {
    const proposal = transitionProposalSchema.parse({
      ...validProposal(),
      approval_request: {
        approver: "reviewer",
        reason: "Reviewer must confirm evidence.",
      },
    });

    expect(proposal.approval_request?.approver).toBe("reviewer");
  });

  it("accepts a proposal that carries every evidence type", () => {
    const proposal = transitionProposalSchema.parse({
      ...validProposal(),
      evidence: [
        { type: "test", name: "unit", status: "skipped" },
        { type: "artifact", id: "a_01" },
        { type: "check", name: "lint", status: "passed" },
      ],
    });

    expect(proposal.evidence).toHaveLength(3);
  });

  it("rejects a proposal with type-only evidence", () => {
    const payload = { ...validProposal(), evidence: [{ type: "test" }] };

    expect(proposalIssuePaths(payload)).toContain("evidence.0.name");
    expect(proposalIssuePaths(payload)).toContain("evidence.0.status");
  });

  it("rejects a proposal without a run id", () => {
    const payload = validProposal();
    delete payload.run_id;

    expect(transitionProposalSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a proposal with an empty summary", () => {
    const payload = { ...validProposal(), summary: "" };

    expect(transitionProposalSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown transition proposal field", () => {
    const payload = { ...validProposal(), unexpected_field: true };

    expect(transitionProposalSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects non-array evidence", () => {
    const payload = { ...validProposal(), evidence: "tests passed" };

    expect(transitionProposalSchema.safeParse(payload).success).toBe(false);
  });
});

describe("transitionProposalSchema credential scanning", () => {
  const CREDENTIAL_VALUE = [
    "sk",
    "test",
    "credential",
    "0123456789abcdef",
  ].join("-");

  function proposalIssues(
    payload: unknown,
  ): { path: string; message: string }[] {
    const parsed = transitionProposalSchema.safeParse(payload);

    if (parsed.success) {
      return [];
    }

    return parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
  }

  function expectCredentialIssueAt(payload: unknown, path: string): void {
    expect(proposalIssues(payload)).toContainEqual({
      path,
      message: "must not contain a credential value",
    });
  }

  it("accepts a proposal whose free text carries no credential", () => {
    const payload = {
      ...validProposal(),
      evidence: [
        { type: "test", name: "unit", status: "passed", detail: "42 tests" },
        { type: "artifact", id: "a_01", detail: "diff summary" },
        {
          type: "check",
          name: "lint",
          status: "passed",
          detail: "eslint clean",
        },
      ],
      completed_checks: ["unit", "lint"],
      unresolved_risks: ["Flaky network tests"],
      approval_request: {
        approver: "human",
        reason: "Confirm the evidence before promotion.",
      },
    };

    expect(transitionProposalSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects a credential in the summary", () => {
    expectCredentialIssueAt(
      { ...validProposal(), summary: `Deployed with ${CREDENTIAL_VALUE}` },
      "summary",
    );
  });

  it("rejects a credential in any completed check", () => {
    expectCredentialIssueAt(
      {
        ...validProposal(),
        completed_checks: ["unit", `curl with ${CREDENTIAL_VALUE}`],
      },
      "completed_checks.1",
    );
  });

  it("rejects a credential in any unresolved risk", () => {
    expectCredentialIssueAt(
      {
        ...validProposal(),
        unresolved_risks: ["none", `rotate ${CREDENTIAL_VALUE}`],
      },
      "unresolved_risks.1",
    );
  });

  it("rejects a credential in the approval request reason", () => {
    expectCredentialIssueAt(
      {
        ...validProposal(),
        approval_request: {
          approver: "reviewer",
          reason: `Reviewer must rotate ${CREDENTIAL_VALUE}`,
        },
      },
      "approval_request.reason",
    );
  });

  it("rejects a credential in an evidence name", () => {
    const entries = [
      { type: "test", name: `unit ${CREDENTIAL_VALUE}`, status: "passed" },
      { type: "check", name: `lint ${CREDENTIAL_VALUE}`, status: "passed" },
    ];

    for (const entry of entries) {
      expectCredentialIssueAt(
        { ...validProposal(), evidence: [entry] },
        "evidence.0.name",
      );
    }
  });

  it("rejects a credential in an evidence detail", () => {
    const entries = [
      {
        type: "test",
        name: "unit",
        status: "passed",
        detail: `log ${CREDENTIAL_VALUE}`,
      },
      { type: "artifact", id: "a_01", detail: `diff ${CREDENTIAL_VALUE}` },
      {
        type: "check",
        name: "lint",
        status: "passed",
        detail: `output ${CREDENTIAL_VALUE}`,
      },
    ];

    for (const entry of entries) {
      expectCredentialIssueAt(
        { ...validProposal(), evidence: [entry] },
        "evidence.0.detail",
      );
    }
  });

  it("rejects a credential in a later evidence entry", () => {
    expectCredentialIssueAt(
      {
        ...validProposal(),
        evidence: [
          { type: "test", name: "unit", status: "passed" },
          { type: "artifact", id: "a_01", detail: `diff ${CREDENTIAL_VALUE}` },
        ],
      },
      "evidence.1.detail",
    );
  });
});
