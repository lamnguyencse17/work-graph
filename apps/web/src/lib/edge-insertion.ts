import type { BoardGraph, CreateEdgeInput } from "./types";

export function splitEdgeForInsertion(
  edge: BoardGraph["edges"][number],
  insertedNodeId: string,
): [CreateEdgeInput, CreateEdgeInput] {
  const shared = {
    board_id: edge.board_id,
    type: edge.type,
    required: edge.required,
    ...(edge.label === null ? {} : { label: edge.label }),
  };
  return [
    {
      ...shared,
      source_node_id: edge.source_node_id,
      target_node_id: insertedNodeId,
    },
    {
      ...shared,
      source_node_id: insertedNodeId,
      target_node_id: edge.target_node_id,
    },
  ];
}
