import type { StageNode } from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import {
  BOARD_TEMPLATES,
  buildBoardStages,
  describeDomainTemplates,
} from "../src/graph/board-templates";

/**
 * Every template a board can be created from, held to the same two facts: the
 * stages are a valid board (identity, order, transitions that name a lane that
 * exists, and a path from intake to done), and the checks a stage requires
 * belong to that domain rather than to every domain.
 *
 * The second fact is the one a person feels: a research board that demands
 * `unit` and `typecheck` before its synthesis may be published is a board whose
 * review stage can never be satisfied, which reads as a broken workflow rather
 * than as the wrong template.
 */

const NOW = "2026-01-01T00:00:00.000Z";
const BOARD = "b_template";
const SOFTWARE_CHECKS = ["unit", "typecheck"];
const SOFTWARE_ARTIFACTS = ["diff_summary", "test_result"];
const NON_CODING = ["research", "writing", "ops"] as const;

function stagesFor(template: (typeof BOARD_TEMPLATES)[number]): StageNode[] {
  return buildBoardStages(BOARD, template, undefined, NOW);
}

function policy(stage: StageNode) {
  return stage.stage.policy;
}

/** Every lane a stage can move work to must exist on the same board. */
function unreachableTargets(stages: readonly StageNode[]): string[] {
  const states = new Set(stages.map((stage) => stage.workflow_state));
  const missing: string[] = [];
  for (const stage of stages) {
    for (const target of policy(stage).allowed_to) {
      if (!states.has(target)) missing.push(`${stage.title} → ${target}`);
    }
    // `allowed_from` is deliberately not checked against the board: a scratch
    // Done lane accepts work from any state another board defines, so naming a
    // state this board does not draw is the shape that lane is for.
  }
  return missing;
}

/** Whether work can reach `done` from the first lane without a lost state. */
function reachesDone(stages: readonly StageNode[]): boolean {
  const byState = new Map(stages.map((stage) => [stage.workflow_state, stage]));
  const start = stages[0];
  if (start === undefined) return false;
  const seen = new Set<string>();
  const queue = [start.workflow_state];
  while (queue.length > 0) {
    const state = queue.shift();
    if (state === undefined || seen.has(state)) continue;
    seen.add(state);
    if (state === "done") return true;
    const stage = byState.get(state);
    if (stage === undefined) continue;
    for (const target of policy(stage).allowed_to) queue.push(target);
  }
  return false;
}

describe("board templates", () => {
  it("ships the default board, a scratch board, and four domain boards", () => {
    expect([...BOARD_TEMPLATES]).toEqual([
      "default",
      "scratch",
      "software",
      "research",
      "writing",
      "ops",
    ]);
    expect(describeDomainTemplates().map((entry) => entry.template)).toEqual([
      "software",
      "research",
      "writing",
      "ops",
    ]);
  });

  for (const template of BOARD_TEMPLATES) {
    it(`${template}: creates an ordered, parseable board whose lanes all exist`, () => {
      const stages = stagesFor(template);
      expect(stages.length).toBeGreaterThan(0);
      expect(stages.map((stage) => stage.order)).toEqual(
        stages.map((_, index) => index),
      );
      expect(new Set(stages.map((stage) => stage.id)).size).toBe(stages.length);
      expect(unreachableTargets(stages)).toEqual([]);
      for (const stage of stages) {
        expect(stage.board_id).toBe(BOARD);
        // The template's own stage config, not a column row.
        expect(stage.kind).toBe("stage");
        expect(stage.stage_node_id).toBeNull();
      }
    });

    it(`${template}: reaches done from its intake lane`, () => {
      expect(reachesDone(stagesFor(template))).toBe(true);
    });
  }

  for (const template of NON_CODING) {
    it(`${template}: asks for no software-engineering check or artifact`, () => {
      const stages = stagesFor(template);
      for (const stage of stages) {
        for (const check of policy(stage).required_checks) {
          expect(SOFTWARE_CHECKS, `${template}: ${stage.title}`).not.toContain(
            check,
          );
        }
        for (const artifact of policy(stage).required_artifacts) {
          expect(
            SOFTWARE_ARTIFACTS,
            `${template}: ${stage.title}`,
          ).not.toContain(artifact);
        }
      }
      // And they do ask for their own domain's evidence, or the review stage
      // would be satisfied by nothing at all.
      const review = stages.find((stage) => stage.workflow_state === "review");
      expect(review).toBeDefined();
      expect(
        policy(review as StageNode).required_checks.length,
      ).toBeGreaterThan(0);
      expect(
        policy(review as StageNode).required_artifacts.length,
      ).toBeGreaterThan(0);
    });
  }

  it("software: its review asks for the code evidence a change produces", () => {
    const review = stagesFor("software").find(
      (stage) => stage.workflow_state === "review",
    );
    expect(review).toBeDefined();
    expect(policy(review as StageNode).required_checks).toEqual(
      expect.arrayContaining(SOFTWARE_CHECKS),
    );
    expect(policy(review as StageNode).required_artifacts).toEqual(
      expect.arrayContaining(SOFTWARE_ARTIFACTS),
    );
  });

  for (const template of [
    "default",
    "software",
    "research",
    "writing",
    "ops",
  ] as const) {
    it(`${template}: hands a finished run to review and marks done as satisfying`, () => {
      const stages = stagesFor(template);
      const running = stages.find(
        (stage) => stage.workflow_state === "running",
      );
      expect(running).toBeDefined();
      expect(policy(running as StageNode).runtime_controlled).toBe(true);
      expect(policy(running as StageNode).advance_on_complete).toBe("review");
      const done = stages.find((stage) => stage.workflow_state === "done");
      expect(done).toBeDefined();
      expect(policy(done as StageNode).satisfying_states).toEqual(["done"]);
    });
  }

  it("still lets explicit stages replace a template, in the caller's order", () => {
    const stages = buildBoardStages(
      BOARD,
      "research",
      [
        { name: "Collect", workflow_state: "triage" },
        { name: "Read", workflow_state: "done" },
      ],
      NOW,
    );
    expect(stages.map((stage) => stage.title)).toEqual(["Collect", "Read"]);
    expect(policy(stages[1] as StageNode).satisfying_states).toEqual([]);
  });

  it("gives a bare scratch board one Done lane that is the definition of done", () => {
    const stages = buildBoardStages(BOARD, "scratch", undefined, NOW);
    expect(stages).toHaveLength(1);
    expect(stages[0]?.workflow_state).toBe("done");
    expect(policy(stages[0] as StageNode).exit_criteria).toEqual([
      "definition_of_done_met",
    ]);
  });
});
