"use client";

import { useState, type SyntheticEvent } from "react";
import type { Edge, WorkNode } from "@work-graph/contracts";
import { Link2, Plus, Trash2 } from "lucide-react";
import { useBoard } from "./board-context";
import { InsertNodeDialog } from "./create-dialogs";
import { partitionEdges } from "@/lib/edge-summary";

/** How one edge type reads from each end. The raw type stays visible below. */
export const EDGE_PHRASE: Record<
  Edge["type"],
  { outgoing: string; incoming: string }
> = {
  blocks: { outgoing: "blocks", incoming: "blocks this" },
  decomposes: { outgoing: "decomposes", incoming: "decomposes this" },
  informs: { outgoing: "informs", incoming: "informs this" },
  follows: { outgoing: "follows", incoming: "follows this" },
  relates: { outgoing: "relates to", incoming: "relates to this" },
};

/**
 * One dependency, read from the node it belongs to: as the edge's source the
 * node blocks, reviews, or informs its target; as the target it is blocked,
 * reviewed, or informed by its source.
 */
function DependencyRow({
  edge,
  outgoing,
  nodes,
  onDelete,
  onInsert,
}: {
  edge: Edge;
  outgoing: boolean;
  nodes: readonly WorkNode[];
  onDelete: (id: string) => void;
  onInsert: (edge: Edge) => void;
}) {
  const otherId = outgoing ? edge.target_node_id : edge.source_node_id;
  const other = nodes.find((item) => item.id === otherId);
  const title = other?.title ?? otherId;
  const phrase = EDGE_PHRASE[edge.type];
  return (
    <div className="connection-row">
      <div>
        <strong>
          {outgoing
            ? `${phrase.outgoing} ${title}`
            : `${title} ${phrase.incoming}`}
        </strong>
        <span>{edge.type}</span>
      </div>
      <div className="connection-row-actions">
        {/* Bridging a node into an existing relation lives here now that the
            canvas draws stages instead of dependency edges. */}
        <button
          type="button"
          className="icon-button"
          onClick={() => onInsert(edge)}
          aria-label={`Insert a node on the ${edge.type} edge`}
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={() => onDelete(edge.id)}
          aria-label={`Delete ${edge.type} edge`}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  );
}

export function Dependencies({
  node,
  connections,
}: {
  node: WorkNode;
  connections: Edge[];
}) {
  const board = useBoard();
  const [targetId, setTargetId] = useState("");
  const [type, setType] = useState<Edge["type"]>("blocks");
  const [insertEdge, setInsertEdge] = useState<Edge | null>(null);
  const nodes = board.graph?.work_nodes ?? [];
  const candidates = nodes.filter((item) => item.id !== node.id);
  const { outgoing, incoming } = partitionEdges(node.id, connections);

  const titleOf = (id: string): string =>
    nodes.find((item) => item.id === id)?.title ?? id;

  async function add(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (targetId.length === 0 || board.boardId === null) return;
    try {
      await board.createEdge({
        board_id: board.boardId,
        source_node_id: node.id,
        target_node_id: targetId,
        type,
        required: true,
      });
      setTargetId("");
    } catch {
      // The shared error banner carries the actionable message.
    }
  }

  return (
    <div className="inspector-body">
      <form
        className="connection-form"
        onSubmit={(event) => {
          void add(event);
        }}
      >
        <label>
          Target node
          <select
            value={targetId}
            onChange={(event) => setTargetId(event.currentTarget.value)}
            required
          >
            <option value="">Select node</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Edge type
          <select
            value={type}
            onChange={(event) =>
              setType(event.currentTarget.value as Edge["type"])
            }
          >
            {/* One list: a type added to EDGE_PHRASE is creatable here too. */}
            {(Object.keys(EDGE_PHRASE) as Edge["type"][]).map((value) => (
              <option key={value} value={value}>
                {value[0]?.toUpperCase() ?? ""}
                {value.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="button secondary"
          disabled={targetId.length === 0}
        >
          <Link2 size={15} /> Add edge
        </button>
      </form>
      <div className="connection-list">
        {outgoing.length === 0 ? null : (
          <>
            <div className="inspector-section-title">Outgoing</div>
            {outgoing.map((edge) => (
              <DependencyRow
                key={edge.id}
                edge={edge}
                outgoing
                nodes={nodes}
                onDelete={(id) => {
                  void board.deleteEdge(id).catch(() => undefined);
                }}
                onInsert={setInsertEdge}
              />
            ))}
          </>
        )}
        {incoming.length === 0 ? null : (
          <>
            <div className="inspector-section-title">Incoming</div>
            {incoming.map((edge) => (
              <DependencyRow
                key={edge.id}
                edge={edge}
                outgoing={false}
                nodes={nodes}
                onDelete={(id) => {
                  void board.deleteEdge(id).catch(() => undefined);
                }}
                onInsert={setInsertEdge}
              />
            ))}
          </>
        )}
        {connections.length === 0 ? (
          <p className="muted">No dependencies yet.</p>
        ) : null}
      </div>
      {insertEdge === null ? null : (
        <InsertNodeDialog
          sourceTitle={titleOf(insertEdge.source_node_id)}
          targetTitle={titleOf(insertEdge.target_node_id)}
          onClose={() => setInsertEdge(null)}
          onInsert={async (input) => {
            await board.insertNodeOnEdge(insertEdge.id, input);
            setInsertEdge(null);
          }}
        />
      )}
    </div>
  );
}
