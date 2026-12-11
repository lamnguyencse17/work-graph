import { stageNodeSchema, type StageNode } from "@work-graph/contracts";

import type { DatabaseHandle } from "../../src/db/client";
import { GraphRepository } from "../../src/graph/repository";

export const STAGE_SEEDED_AT = "2026-11-28T00:00:00.000Z";

/**
 * Seeds a stage through the repository, not through SQL.
 *
 * A stage is a node, so any test that needs a column needs a stage node with a valid
 * `stage_json`; a hand-written insert drifts from the schema the moment a column is added,
 * which is exactly how the legacy `columns` table survived as long as it did.
 */
export function seedStage(
  handle: DatabaseHandle,
  input: {
    id: string;
    boardId: string;
    title: string;
    workflowState: string;
    order?: number;
  },
): StageNode {
  const repository = new GraphRepository(handle);
  return repository.createStageNode(
    stageNodeSchema.parse({
      id: input.id,
      board_id: input.boardId,
      kind: "stage",
      title: input.title,
      body: "",
      workflow_state: input.workflowState,
      stage_node_id: null,
      order: input.order ?? 0,
      stage: {
        description: "",
        guide_markdown: `${input.title} guide`,
        color_token: null,
        icon: null,
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
      metadata: {},
      created_at: STAGE_SEEDED_AT,
      updated_at: STAGE_SEEDED_AT,
    }),
  );
}
