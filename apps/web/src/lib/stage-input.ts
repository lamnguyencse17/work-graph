import type { StageNode } from "@work-graph/contracts";
import type { UpdateStageInput } from "@/lib/types";

/**
 * The stage shape an edit is written with: every field the contract requires, taken
 * from the stage as it is, with the caller's changes on top.
 *
 * Two surfaces write stages — the stage panel, which edits fields, and the board tab,
 * which copies a board-wide attempt limit into every stage. Both must carry the rest
 * of the stage forward unchanged, or a save flattens tuning nobody touched, so the
 * defaults live here once instead of beside each form.
 */
export function stageUpdateInput(
  stage: StageNode,
  overrides: Partial<UpdateStageInput> = {},
): UpdateStageInput {
  return {
    title: stage.title,
    description: stage.body,
    guide_markdown: stage.stage.guide_markdown,
    workflow_state: stage.workflow_state,
    order: stage.order,
    policy: stage.stage.policy,
    default_executor_profile_id: stage.stage.default_executor_profile_id,
    default_reviewer_profile_id: stage.stage.default_reviewer_profile_id,
    retry_policy: stage.stage.retry_policy,
    ...overrides,
  };
}
