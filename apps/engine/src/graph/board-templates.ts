import {
  boardTemplateSchema,
  stageNodeSchema,
  type BoardTemplate,
  type Column,
  type StageNode,
} from "@work-graph/contracts";
import {
  createDefaultColumns,
  DEFAULT_BOARD_STATES,
} from "@work-graph/workflow";

/**
 * The template names live in the HTTP contract now: the web form chooses from
 * the same list the seeder branches on, and both read it from one place.
 */
export const BOARD_TEMPLATES = boardTemplateSchema.options;
export type { BoardTemplate };

/**
 * The default board is the six stages the board view can actually draw, in
 * board order. Their policy, guides and colours come from
 * `createDefaultColumns`, which remains the single definition of the template.
 */
const DEFAULT_TEMPLATE_STATES = DEFAULT_BOARD_STATES;

export interface BoardStageSpec {
  readonly name: string;
  readonly workflow_state: string;
}

const DEFINITION_OF_DONE_GUIDE =
  "Work is finished here. It enters Done only when the definition of done is met: the acceptance criteria and required evidence are complete.";

const SCRATCH_GUIDE =
  "Describe what belongs in this stage and what has to be true before work leaves it.";

const SCRATCH_TRANSITION_SOURCES = [
  "triage",
  "ready",
  "running",
  "review",
  "done",
  "archived",
] as const;

export function stageNodeFromColumn(
  column: Column,
  order: number,
  now: string,
): StageNode {
  return stageNodeSchema.parse({
    id: column.id,
    board_id: column.board_id,
    kind: "stage",
    title: column.name,
    body: column.description,
    workflow_state: column.workflow_state,
    stage_node_id: null,
    order,
    stage: {
      description: column.description,
      guide_markdown: column.guide_markdown,
      color_token: column.color_token,
      icon: column.icon,
      policy: column.policy,
      default_executor_profile_id: column.default_executor_profile_id,
      default_reviewer_profile_id: column.default_reviewer_profile_id,
      retry_policy: column.retry_policy,
      policy_version: column.policy_version,
    },
    metadata: {},
    created_at: now,
    updated_at: now,
  });
}

function defaultTemplateStages(boardId: string, now: string): StageNode[] {
  const columns = createDefaultColumns(boardId);
  const shipped = new Set<string>(DEFAULT_TEMPLATE_STATES);

  return DEFAULT_TEMPLATE_STATES.map((state, order) => {
    const column = columns.find(
      (candidate) => candidate.workflow_state === state,
    );

    if (column === undefined) {
      throw new Error(
        `createDefaultColumns no longer defines the ${state} stage`,
      );
    }

    // The specs are written for the full nine-stage workflow. A six-stage board has to
    // drop the transition targets it does not create, or a stage offers to move work to
    // a state with no column and the transition is refused at the far end.
    return stageNodeFromColumn(
      {
        ...column,
        policy: {
          ...column.policy,
          allowed_from: column.policy.allowed_from.filter((target) =>
            shipped.has(target),
          ),
          allowed_to: column.policy.allowed_to.filter((target) =>
            shipped.has(target),
          ),
        },
      },
      order,
      now,
    );
  });
}

function scratchStage(
  boardId: string,
  spec: BoardStageSpec,
  order: number,
  definitionOfDone: boolean,
  now: string,
): StageNode {
  return stageNodeSchema.parse({
    id: `s_${boardId}_${spec.workflow_state}_${order}`,
    board_id: boardId,
    kind: "stage",
    title: spec.name,
    body: definitionOfDone
      ? "The definition of done for this board."
      : `What "${spec.name}" means for this board.`,
    workflow_state: spec.workflow_state,
    stage_node_id: null,
    order,
    stage: {
      description: definitionOfDone
        ? "Work is complete only when the definition of done is met."
        : `Work in ${spec.name}.`,
      guide_markdown: definitionOfDone
        ? DEFINITION_OF_DONE_GUIDE
        : SCRATCH_GUIDE,
      color_token: definitionOfDone ? "emerald" : null,
      icon: definitionOfDone ? "circle-check" : null,
      policy: {
        allowed_from: definitionOfDone
          ? [...SCRATCH_TRANSITION_SOURCES]
          : [spec.workflow_state],
        allowed_to: definitionOfDone ? ["archived"] : [],
        entry_criteria: [],
        exit_criteria: definitionOfDone ? ["definition_of_done_met"] : [],
        required_artifacts: [],
        required_checks: [],
        satisfying_states: definitionOfDone ? ["done"] : [],
        approval_policy: "none",
        approval_condition: null,
        executor_override: null,
        wip_limit: null,
        runtime_controlled: false,
      },
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      retry_policy: {},
      policy_version: 1,
    },
    metadata: {},
    created_at: now,
    updated_at: now,
  });
}

/**
 * The stages a new board starts with.
 *
 * `default` is the six-stage template. `scratch` is a single Done stage whose
 * policy marks it as the definition of done; explicit `stages` replace it in
 * the order the caller gave.
 */
export function buildBoardStages(
  boardId: string,
  template: BoardTemplate,
  stages: readonly BoardStageSpec[] | undefined,
  now: string,
): StageNode[] {
  if (template === "default") {
    return defaultTemplateStages(boardId, now);
  }

  const specs: readonly BoardStageSpec[] =
    stages === undefined || stages.length === 0
      ? [{ name: "Done", workflow_state: "done" }]
      : stages;

  const definitionOfDone = stages === undefined || stages.length === 0;

  return specs.map((spec, order) =>
    scratchStage(boardId, spec, order, definitionOfDone, now),
  );
}
