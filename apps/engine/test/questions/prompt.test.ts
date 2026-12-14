import { describe, expect, it } from "vitest";
import { questionContext, questionPrompt } from "../../src/questions/prompt";
import { questionRun } from "../../src/questions/runner";

const NOW = "2026-12-09T00:00:00.000Z";

function node(overrides: Record<string, unknown> = {}) {
  return {
    id: "n_1",
    board_id: "b_1",
    kind: "work" as const,
    title: "REVIEW EPIC PROJ-489",
    body: "Read the epic and say whether it is ready to build.",
    workflow_state: "review",
    stage_node_id: "c_review",
    parent_node_id: null,
    executor_platform: null,
    executor_profile_id: null,
    model_override: null,
    reviewer_profile_id: null,
    review_required: false,
    allow_decompose_override: null,
    retry_policy: {
      max_attempts: 1,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    },
    workspace_id: null,
    priority: 0,
    acceptance_criteria: [
      "Names every gap with a file",
      "Says what to do next",
    ],
    metadata: {},
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

describe("what a question is answered against", () => {
  it("carries the card as it stands and what the latest run concluded", () => {
    const context = questionContext({
      node: node() as never,
      latestRun: {
        id: 17,
        role: "reviewer",
        status: "completed",
        exit_reason: "Completed.",
        usage: { input_tokens: 100, output_tokens: 20 },
      } as never,
      artifacts: [
        {
          name: "REVIEW-PROJ-489-R2.txt",
          sizeBytes: 33035,
          content:
            "The away rule lives in LeaveRequestPolicy, not in the controller.",
        },
      ],
    });

    expect(context).toContain("# REVIEW EPIC PROJ-489");
    expect(context).toContain("Lane: review");
    expect(context).toContain(
      "Read the epic and say whether it is ready to build.",
    );
    expect(context).toContain("- Names every gap with a file");
    expect(context).toContain("Run 17 (reviewer) ended completed");
    // A name and a byte count answer nothing: the file is in the snapshot.
    expect(context).toContain("### REVIEW-PROJ-489-R2.txt (33035 bytes)");
    expect(context).toContain(
      "The away rule lives in LeaveRequestPolicy, not in the controller.",
    );
  });

  it("names a file it could not read instead of showing nothing", () => {
    const context = questionContext({
      node: node() as never,
      latestRun: null,
      artifacts: [{ name: "gone.md", sizeBytes: 12, content: null }],
    });

    expect(context).toContain(
      "- gone.md (12 bytes; the file could not be read)",
    );
  });

  it("clips a file to the question's share and says where it stopped", () => {
    const context = questionContext({
      node: node() as never,
      latestRun: null,
      artifacts: [
        { name: "huge.md", sizeBytes: 90_000, content: "x".repeat(30_000) },
      ],
    });

    expect(context).toContain(
      "… clipped here: the rest of this file is not in the snapshot",
    );
    expect(context.length).toBeLessThan(20_000);
  });

  it("says a card has not run rather than inventing a run", () => {
    const context = questionContext({
      node: node({ body: "  " }) as never,
      latestRun: null,
      artifacts: [],
    });

    expect(context).toContain("(the card has no body yet)");
    expect(context).toContain("This card has not run yet.");
  });
});

describe("a question with a file attached", () => {
  const attached = [
    { name: "bug.png", media_type: "image/png", size_bytes: 2048 },
  ];

  it("names the file, and says a text-only answerer never saw it", () => {
    const context = questionContext({
      node: node() as never,
      latestRun: null,
      artifacts: [],
      attachments: attached,
      seesImages: false,
    });

    // A picture the model was not shown must not be described by it.
    expect(context).toContain("no image — only these names");
    expect(context).toContain("- bug.png (image/png, 2048 bytes)");
    expect(context).toContain("a run on this card can open the files");
  });

  it("says the image is in front of the answerer when it is", () => {
    const context = questionContext({
      node: node() as never,
      latestRun: null,
      artifacts: [],
      attachments: attached,
      seesImages: true,
    });

    expect(context).toContain("attached to this message, as images");
    expect(context).not.toContain("no image — only these names");
  });
});

describe("the prompt for a side question", () => {
  it("frames the answer as read by nobody but the asker", () => {
    const prompt = questionPrompt({
      context: "# Card\n\nSomething.",
      question: "  Does the away rule need a server check?  ",
    });

    // The isolation guarantee, in the words the model is given: this answer does
    // not become part of the card and does not cause work.
    expect(prompt).toContain(
      "your\nanswer is read by the person who asked and nothing else",
    );
    expect(prompt).toContain("It is not written into");
    // What the snapshot cannot hold is named, so a question that needs a repository
    // or a pull request gets that answer rather than an invented one.
    expect(prompt).toContain(
      "no git history, no pull request, no network and no shell",
    );
    expect(prompt).toContain("say that a run on this card can go");
    expect(prompt).toContain("do not say the same limit in two ways");
  });

  it("puts the question after the snapshot, unindented and trimmed", () => {
    const prompt = questionPrompt({
      context: "# Card",
      question: "  Which file holds the away rule?  ",
    });

    expect(prompt.indexOf("# Snapshot")).toBeLessThan(
      prompt.indexOf("# The question"),
    );
    expect(prompt).toContain("\nWhich file holds the away rule?\n");
    expect(prompt).not.toContain("  Which file holds");
  });
});

describe("the run a provider is handed for a question", () => {
  it("is accepted by the run contract, so a contract change breaks here first", () => {
    // The provider takes a Run. A question is not one, so this object is synthetic
    // and never stored — which is exactly why it has to satisfy the schema, or a
    // live answer fails at the last moment instead of in a test.
    const run = questionRun({
      node: node() as never,
      platform: "hermes",
      clock: () => "2026-11-29T00:00:00.000Z",
    });

    expect(run.status).toBe("queued");
    expect(run.node_id).toBe("n_1");
    expect(run.started_at).toBeNull();
    expect(run.workspace_id).toBeNull();
  });
});
