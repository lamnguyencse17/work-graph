import { describe, expect, it } from "vitest";
import {
  columnSchema,
  providerProfileSchema,
  workNodeSchema,
  type Column,
  type ProviderProfile,
  type StageNode,
  type WorkNode,
} from "@work-graph/contracts";
import { closeDatabase, openDatabase } from "../../src/db/client";
import { stageNodeFromColumn } from "../../src/graph/board-templates";
import { GraphRepository } from "../../src/graph/repository";
import type { BoardRecord } from "../../src/types";
import * as ids from "../support/ids";

/**
 * The engine half of `docs/performance-budgets.md`.
 *
 * A board is read as one snapshot: every stage, every work node, every edge, every
 * readiness verdict. The budget is the wall clock for that read at the size the
 * board is designed to hold, so a query that starts to grow — a per-stage count, a
 * per-node lookup — trips it instead of being discovered when a board feels slow.
 *
 * This file runs from `pnpm perf`, not from `pnpm check`: a wall-clock assertion in
 * the ordinary suite turns a busy machine into a red build.
 */

const T0 = "2026-12-01T00:00:00.000Z";
// Measured 22 ms at 200 stages / 400 work nodes. The ceiling is ~18x that: a snapshot
// that grows per stage or per node trips it, a busy machine does not.
const BUDGET_MS = 400;

function board(): BoardRecord {
  return {
    id: ids.boardId("b_perf"),
    name: "Perf board",
    goal: "Ship a board big enough to measure",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: T0,
    updated_at: T0,
  };
}

function profile(): ProviderProfile {
  return providerProfileSchema.parse({
    id: "pp_perf",
    platform: "hermes",
    name: "Perf profile",
    models: [{ id: "model_a" }],
    role_defaults: { worker: "model_a", orchestrator: null, reviewer: null },
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    effort: null,
    created_at: T0,
    updated_at: T0,
  });
}

function stage(id: string, order: number): StageNode {
  // The same projection the board templates use, so the fixture cannot drift from
  // what a created stage actually is.
  const column: Column = columnSchema.parse({
    id,
    board_id: "b_perf",
    name: id,
    description: "",
    guide_markdown: "Guide.",
    order,
    color_token: null,
    icon: null,
    workflow_state: "running",
    policy: {},
    retry_policy: {},
    policy_version: 1,
  });
  return stageNodeFromColumn(column, order, T0);
}

function work(id: string, stageNodeId: string): WorkNode {
  return workNodeSchema.parse({
    id,
    board_id: "b_perf",
    kind: "work",
    title: id,
    body: "",
    workflow_state: "running",
    stage_node_id: stageNodeId,
    order: 0,
    executor_profile_id: null,
    reviewer_profile_id: null,
    review_required: false,
    allow_decompose_override: null,
    retry_policy: {},
    priority: 0,
    created_at: T0,
    updated_at: T0,
  });
}

describe("board snapshot read", () => {
  it("reads a 200-stage board inside its budget", () => {
    const database = openDatabase(":memory:");
    try {
      const repository = new GraphRepository(database);
      repository.createBoard(board());
      repository.createProviderProfile(profile());

      const STAGES = 200;
      const PER_STAGE = 2;
      const stages: StageNode[] = [];
      for (let index = 0; index < STAGES; index += 1) {
        const created = stage(`s_perf_${index}`, index);
        repository.createStageNode(created);
        stages.push(created);
      }
      for (const created of stages) {
        for (let index = 0; index < PER_STAGE; index += 1) {
          repository.createWorkNode(
            work(`n_${created.id}_${index}`, created.id),
          );
        }
      }

      const startedAt = performance.now();
      const snapshot = repository.loadGraphSnapshot("b_perf");
      const elapsed = performance.now() - startedAt;

      // Printed so the first run sets the number in docs/performance-budgets.md,
      // and so a slow run says what it measured instead of only that it failed.
      const workNodes = snapshot.work_nodes ?? snapshot.nodes;
      console.log(
        `board snapshot: ${snapshot.columns.length} stages, ` +
          `${workNodes.length} work nodes in ${elapsed.toFixed(1)} ms ` +
          `(budget ${BUDGET_MS} ms)`,
      );

      expect(snapshot.columns).toHaveLength(STAGES);
      expect(workNodes).toHaveLength(STAGES * PER_STAGE);
      expect(elapsed).toBeLessThan(BUDGET_MS);
    } finally {
      closeDatabase(database);
    }
  });
});
