import type { Interaction, Run } from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import {
  answerIdempotencyKey,
  answerResponse,
  answerableDialog,
  dialogCapabilityReason,
  dialogDetails,
  isLateAnswer,
} from "../src/lib/dialogs";
import * as ids from "./support/ids";

function interaction(overrides: Partial<Interaction> = {}): Interaction {
  return {
    id: "i_1_req_1",
    node_id: "n_1",
    run_id: 1,
    type: "question",
    status: "waiting",
    request: {
      title: "Which mode?",
      prompt: "Pick a mode.",
      options: ["fast", "safe"],
      context: {},
    },
    response: null,
    answered_at: null,
    created_at: "2026-11-30T11:00:00.000Z",
    approver_kind: "human",
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    ...overrides,
  } as Interaction;
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 1,
    node_id: "n_1",
    status: "waiting_input",
    attempt: 1,
    provider_capabilities: { question_prompts: true, permission_prompts: true },
    ...overrides,
  } as Run;
}

describe("answerableDialog", () => {
  it("prefers the waiting dialog for this run", () => {
    const waiting = interaction();
    const expired = interaction({
      id: ids.interactionId("i_1_req_0"),
      status: "expired",
    });

    expect(answerableDialog([expired, waiting], run())).toBe(waiting);
  });

  it("still answers a dialog whose run already ended", () => {
    const expired = interaction({ status: "expired" });

    expect(answerableDialog([expired], run({ status: "completed" }))).toBe(
      expired,
    );
  });

  it("shows nothing for a run that never asked", () => {
    expect(answerableDialog([], run())).toBeNull();
  });
});

describe("isLateAnswer", () => {
  it("treats an expired dialog as late", () => {
    expect(isLateAnswer(interaction({ status: "expired" }))).toBe(true);
  });

  it("treats a waiting dialog as on time", () => {
    expect(isLateAnswer(interaction())).toBe(false);
  });
});

describe("dialogCapabilityReason", () => {
  it("allows a question the provider declared it accepts", () => {
    expect(dialogCapabilityReason(run(), interaction())).toBeNull();
  });

  it("names the missing capability when the provider does not ask questions", () => {
    expect(
      dialogCapabilityReason(
        run({ provider_capabilities: { question_prompts: false } }),
        interaction(),
      ),
    ).toBe("This provider does not accept questions.");
  });

  it("names the missing capability for an approval", () => {
    expect(
      dialogCapabilityReason(
        run({ provider_capabilities: { permission_prompts: false } }),
        interaction({ type: "approval" }),
      ),
    ).toBe("This provider does not accept approval prompts.");
  });

  it("refuses to answer into a run that is no longer active", () => {
    expect(
      dialogCapabilityReason(run({ status: "cancelled" }), interaction()),
    ).toBe("The run is no longer active.");
  });
});

describe("answerResponse", () => {
  it("sends text for a question", () => {
    expect(
      answerResponse(interaction(), { answer: " safe ", respondedBy: "human" }),
    ).toEqual({ answer: "safe", responded_by: "human" });
  });

  it("sends a decision for an approval, keeping the note", () => {
    expect(
      answerResponse(interaction({ type: "approval" }), {
        answer: "looks right",
        respondedBy: "human",
      }),
    ).toEqual({
      approved: true,
      note: "looks right",
      responded_by: "human",
    });
  });

  it("records a refusal as a verdict with the operator's reason", () => {
    expect(
      answerResponse(interaction({ type: "approval" }), {
        answer: "outside the workspace",
        respondedBy: "human",
        approved: false,
      }),
    ).toEqual({
      approved: false,
      note: "outside the workspace",
      responded_by: "human",
    });
  });

  it("omits an empty note rather than sending an empty string", () => {
    // A decision with no reason is a decision, not a blank string the provider
    // would have to interpret.
    expect(
      answerResponse(interaction({ type: "approval" }), {
        answer: "   ",
        respondedBy: "human",
        approved: true,
      }),
    ).toEqual({ approved: true, note: null, responded_by: "human" });
  });
});

describe("dialogDetails", () => {
  it("reads the tool's arguments back for the person deciding", () => {
    const details = dialogDetails(
      interaction({
        type: "approval",
        request: {
          title: "Bash needs approval",
          prompt: "Remove the build directory",
          options: [],
          context: {
            tool_name: "Bash",
            tool_use_id: "toolu_1",
            tool_input: { command: "rm -rf build" },
          },
        },
      }),
    );

    expect(details.toolName).toBe("Bash");
    expect(details.toolInput).toContain('"command": "rm -rf build"');
    expect(details.truncated).toBe(false);
  });

  it("says the arguments were truncated when the adapter could not carry them", () => {
    const details = dialogDetails(
      interaction({
        type: "approval",
        request: {
          title: "Bash needs approval",
          prompt: "Run it",
          options: [],
          context: { tool_name: "Bash", tool_input_truncated: true },
        },
      }),
    );

    expect(details.toolInput).toBeNull();
    expect(details.truncated).toBe(true);
  });

  it("returns nothing to show when the ask carried no context", () => {
    expect(dialogDetails(interaction())).toEqual({
      toolName: null,
      toolInput: null,
      truncated: false,
    });
  });
});

describe("answerIdempotencyKey", () => {
  it("derives one key per dialog", () => {
    expect(answerIdempotencyKey(interaction())).toBe("answer_i_1_req_1");
  });
});
