import { describe, expect, it } from "vitest";
import type { Interaction, Run, WorkNode } from "@work-graph/contracts";
import { deriveAttention } from "../src/lib/attention";
import * as ids from "./support/ids";

const NOW = "2026-11-30T12:00:00.000Z";
const LIVE_LEASE = "2026-11-30T12:05:00.000Z";
const EXPIRED_LEASE = "2026-11-30T11:59:00.000Z";

function run(overrides: Partial<Run> & { id: number; node_id: string }): Run {
  return {
    status: "running",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    lease_expires_at: LIVE_LEASE,
    ended_at: null,
    created_at: "2026-11-30T11:50:00.000Z",
    ...overrides,
  } as Run;
}

function node(id: string, title: string): WorkNode {
  return { id, title } as WorkNode;
}

function interaction(
  overrides: Partial<Interaction> & {
    id: string;
    node_id: string;
    run_id: number;
  },
): Interaction {
  return {
    type: "question",
    status: "waiting",
    request: {
      title: "Pick a storage engine",
      prompt: "Should workflow metadata live in SQLite?",
      options: [],
      context: {},
    },
    created_at: "2026-11-30T11:55:00.000Z",
    ...overrides,
  } as Interaction;
}

function derive(
  overrides: Partial<Parameters<typeof deriveAttention>[0]> = {},
): ReturnType<typeof deriveAttention> {
  return deriveAttention({
    runs: [],
    interactions: [],
    nodes: [],
    selectedNodeId: null,
    acknowledgedRunIds: [],
    now: NOW,
    ...overrides,
  });
}

describe("deriveAttention", () => {
  it("reports a waiting question as needs-input", () => {
    const items = derive({
      runs: [run({ id: ids.runId(1), node_id: ids.nodeId("n_1") })],
      interactions: [
        interaction({
          id: ids.interactionId("i_1"),
          node_id: ids.nodeId("n_1"),
          run_id: 1,
        }),
      ],
      nodes: [node("n_1", "Schema")],
    });

    expect(items).toEqual([
      {
        id: "interaction:i_1",
        kind: "needs_input",
        node_id: "n_1",
        node_title: "Schema",
        run_id: 1,
        attempt: 1,
        retry_reason: null,
        request_title: "Pick a storage engine",
        request_prompt: "Should workflow metadata live in SQLite?",
      },
    ]);
  });

  it("reports a waiting approval as needs-approval", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(1),
          node_id: ids.nodeId("n_1"),
          status: "waiting_approval",
        }),
      ],
      interactions: [
        interaction({
          id: ids.interactionId("i_approval"),
          node_id: ids.nodeId("n_1"),
          run_id: 1,
          type: "approval",
        }),
      ],
      nodes: [node("n_1", "Schema")],
    });

    expect(items.map((item) => item.kind)).toEqual(["needs_approval"]);
  });

  it("reports a retriable failure with its recorded reason", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(4),
          node_id: ids.nodeId("n_2"),
          status: "failed",
          retryability: "retriable",
          retry_reason: "Provider exited before the first result.",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:58:00.000Z",
        }),
      ],
      nodes: [node("n_2", "Parser")],
    });

    expect(items).toEqual([
      expect.objectContaining({
        kind: "failed_retriable",
        node_title: "Parser",
        retry_reason: "Provider exited before the first result.",
      }),
    ]);
  });

  it("reports a reclaimed run because its executor stopped reporting", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(9),
          node_id: ids.nodeId("n_5"),
          status: "reclaimed",
          retryability: "unknown",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:57:00.000Z",
        }),
      ],
      nodes: [node("n_5", "Migration")],
    });

    expect(items).toEqual([
      expect.objectContaining({ kind: "failed_retriable", run_id: 9 }),
    ]);
  });

  it("reports an unclassifiable failure as retryable", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(11),
          node_id: ids.nodeId("n_6"),
          status: "failed",
          retryability: "unknown",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:56:00.000Z",
        }),
      ],
      nodes: [node("n_6", "Importer")],
    });

    expect(items).toEqual([
      expect.objectContaining({ kind: "failed_retriable", run_id: 11 }),
    ]);
  });

  it("reports a completed run on an unopened node as completed-unseen", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(7),
          node_id: ids.nodeId("n_3"),
          status: "completed",
          attempt: 2,
          lease_expires_at: null,
          ended_at: "2026-11-30T11:59:00.000Z",
        }),
      ],
      nodes: [node("n_3", "Docs")],
      selectedNodeId: "n_other",
    });

    expect(items[0]).toMatchObject({
      kind: "completed_unseen",
      attempt: 2,
    });
  });

  it("ignores a waiting interaction on a run whose lease expired", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(1),
          node_id: ids.nodeId("n_1"),
          lease_expires_at: EXPIRED_LEASE,
        }),
      ],
      interactions: [
        interaction({
          id: ids.interactionId("i_1"),
          node_id: ids.nodeId("n_1"),
          run_id: 1,
        }),
      ],
      nodes: [node("n_1", "Schema")],
    });

    expect(items).toEqual([]);
  });

  it("ignores an interaction left on an attempt a retry superseded", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(1),
          node_id: ids.nodeId("n_1"),
          status: "waiting_input",
        }),
        run({ id: ids.runId(2), node_id: ids.nodeId("n_1"), attempt: 2 }),
      ],
      interactions: [
        interaction({
          id: ids.interactionId("i_1"),
          node_id: ids.nodeId("n_1"),
          run_id: 1,
        }),
      ],
      nodes: [node("n_1", "Schema")],
    });

    expect(items).toEqual([]);
  });

  it("ignores a failed attempt a retry superseded", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(3),
          node_id: ids.nodeId("n_2"),
          status: "failed",
          retryability: "retriable",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:40:00.000Z",
        }),
        run({ id: ids.runId(4), node_id: ids.nodeId("n_2"), attempt: 2 }),
      ],
      nodes: [node("n_2", "Parser")],
    });

    expect(items).toEqual([]);
  });

  it("ignores a completion outside the notification window", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(7),
          node_id: ids.nodeId("n_3"),
          status: "completed",
          lease_expires_at: null,
          ended_at: "2026-11-28T11:59:00.000Z",
        }),
      ],
      nodes: [node("n_3", "Docs")],
    });

    expect(items).toEqual([]);
  });

  it("treats the selected node's completion as seen", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(7),
          node_id: ids.nodeId("n_3"),
          status: "completed",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:59:00.000Z",
        }),
      ],
      nodes: [node("n_3", "Docs")],
      selectedNodeId: "n_3",
    });

    expect(items).toEqual([]);
  });

  it("hides a completion the human acknowledged", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(7),
          node_id: ids.nodeId("n_3"),
          status: "completed",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:59:00.000Z",
        }),
      ],
      nodes: [node("n_3", "Docs")],
      acknowledgedRunIds: [7],
    });

    expect(items).toEqual([]);
  });

  it("does not offer a retry for a non-retriable failure", () => {
    const items = derive({
      runs: [
        run({
          id: ids.runId(4),
          node_id: ids.nodeId("n_2"),
          status: "failed",
          retryability: "non_retriable",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:58:00.000Z",
        }),
      ],
      nodes: [node("n_2", "Parser")],
    });

    expect(items).toEqual([]);
  });

  it("orders approval before input before retry before completion", () => {
    const items = derive({
      runs: [
        run({ id: ids.runId(1), node_id: ids.nodeId("n_input") }),
        run({
          id: ids.runId(2),
          node_id: ids.nodeId("n_approval"),
          status: "waiting_approval",
        }),
        run({
          id: ids.runId(3),
          node_id: ids.nodeId("n_failed"),
          status: "failed",
          retryability: "retriable",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:58:00.000Z",
        }),
        run({
          id: ids.runId(4),
          node_id: ids.nodeId("n_done"),
          status: "completed",
          lease_expires_at: null,
          ended_at: "2026-11-30T11:59:30.000Z",
        }),
      ],
      interactions: [
        interaction({
          id: ids.interactionId("i_input"),
          node_id: ids.nodeId("n_input"),
          run_id: 1,
        }),
        interaction({
          id: ids.interactionId("i_approval"),
          node_id: ids.nodeId("n_approval"),
          run_id: 2,
          type: "approval",
        }),
      ],
      nodes: [
        node("n_input", "Input node"),
        node("n_approval", "Approval node"),
        node("n_failed", "Failed node"),
        node("n_done", "Done node"),
      ],
    });

    expect(items.map((item) => item.kind)).toEqual([
      "needs_approval",
      "needs_input",
      "failed_retriable",
      "completed_unseen",
    ]);
  });
});
