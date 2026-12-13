import { z } from "zod";
import { metadataSchema } from "./json";
import {
  boardIdSchema,
  idSchema,
  nodeIdSchema,
  timestampSchema,
} from "./scalars";

/**
 * Typed relationships between nodes. `blocks`, `reviews`, and required
 * `produces` edges gate readiness; `informs`, `follows`, and `relates` do not.
 */
export const edgeTypeSchema = z.enum([
  "blocks",
  "decomposes",
  "informs",
  "follows",
  "relates",
]);
export type EdgeType = z.infer<typeof edgeTypeSchema>;

type EdgeRequiredRule = "required" | "forbidden" | "configurable";

/**
 * Exhaustive policy for every edge type. A new edge type fails typecheck until
 * its readiness behavior is stated here.
 */
const EDGE_REQUIRED_RULE: Record<EdgeType, EdgeRequiredRule> = {
  blocks: "required",
  decomposes: "configurable",
  informs: "forbidden",
  follows: "forbidden",
  relates: "forbidden",
};

export const edgeSchema = z
  .object({
    id: idSchema,
    board_id: boardIdSchema,
    source_node_id: nodeIdSchema,
    target_node_id: nodeIdSchema,
    type: edgeTypeSchema,
    required: z.boolean(),
    label: z.string().min(1).nullable().default(null),
    metadata: metadataSchema.default({}),
    created_at: timestampSchema,
  })
  .strict()
  .superRefine((edge, ctx) => {
    // An edge is a relationship between two nodes, so a node may not relate
    // to itself whatever the edge type. The target is reported because the
    // source already identifies the node the edge starts from.
    if (edge.source_node_id === edge.target_node_id) {
      ctx.addIssue({
        code: "custom",
        message:
          "target_node_id must differ from source_node_id; an edge cannot connect a node to itself",
        path: ["target_node_id"],
      });
    }

    const rule = EDGE_REQUIRED_RULE[edge.type];

    if (rule === "required" && !edge.required) {
      ctx.addIssue({
        code: "custom",
        message: `${edge.type} edges must be required`,
        path: ["required"],
      });
    }

    if (rule === "forbidden" && edge.required) {
      ctx.addIssue({
        code: "custom",
        message: `${edge.type} edges must not be required`,
        path: ["required"],
      });
    }
  });
export type Edge = z.infer<typeof edgeSchema>;
