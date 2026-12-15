"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { Trash2 } from "lucide-react";
import "@/app/graph-view.css";
import { useBoard, type GraphLayer } from "./board-context";
import { EDGE_PHRASE } from "./node-dependencies";
import {
  buildStageGraph,
  stagePosition,
  type StageGraph,
  type StageGraphNode,
} from "@/lib/stage-graph";
import {
  buildDependencyGraph,
  dependencyInput,
  edgeStrokeClass,
  type DependencyGraph,
  type DependencyGraphNode,
} from "@/lib/dependency-graph";
import type { CreateEdgeInput } from "@/lib/types";

type StageFlowData = StageGraphNode & {
  /** The stage layer is a sequence, not a canvas: nothing connects here. */
  interactive?: boolean;
  [key: string]: unknown;
};

function StageFlowNode({ data, selected }: NodeProps<Node<StageFlowData>>) {
  const stage = data;
  const counts = stage.summary;
  const interactive = data.interactive === true;
  // A stage card is read, not wired. The handles still exist — an edge is
  // anchored to a handle, and a transition is drawn between two stages — but
  // nothing can be dragged from them, so they are hidden and inert.
  const handle = (
    position: Position,
    type: "source" | "target",
    id: string,
  ) => (
    <Handle
      id={id}
      type={type}
      position={position}
      isConnectable={interactive}
      className={
        interactive ? undefined : "stage-node-handle stage-node-handle-idle"
      }
    />
  );
  return (
    <article
      className={`stage-node ${selected ? "selected" : ""}`}
      aria-label={`${stage.title} stage`}
    >
      {handle(Position.Left, "target", "in-left")}
      {handle(Position.Right, "target", "in-right")}
      {handle(Position.Top, "target", "in-top")}
      <div className="stage-node-topline">
        <span className="stage-node-order">Stage {stage.order + 1}</span>
        <span>{stage.workflow_state}</span>
      </div>
      <strong className="stage-node-title">{stage.title}</strong>
      <div className="stage-node-counts">
        <span className="stage-count stage-count-total">
          {counts.total} total
        </span>
        {/* A counter that reads zero is a lane telling you nothing five times.
            The number is drawn when there is one, and the lane header above the
            board already states the zero for anyone who wants it. */}
        {counts.active > 0 ? (
          <span className="stage-count stage-count-active">
            {counts.active} active
          </span>
        ) : null}
        {counts.waiting > 0 ? (
          <span className="stage-count stage-count-waiting">
            {counts.waiting} waiting
          </span>
        ) : null}
        {counts.failed > 0 ? (
          <span className="stage-count stage-count-failed">
            {counts.failed} failed
          </span>
        ) : null}
        {counts.retries > 0 ? (
          <span className="stage-count stage-count-retries">
            {counts.retries} retries
          </span>
        ) : null}
      </div>
      <div className="stage-node-footer">
        <span className="stage-node-wip">
          {stage.wip_limit === null ? "No WIP limit" : `WIP ${stage.wip_limit}`}
        </span>
        <span className="stage-node-executor">
          {stage.executor_name ?? "No executor"}
        </span>
      </div>
      {interactive ? (
        <>
          <Handle id="in-bottom" type="target" position={Position.Bottom} />
          <Handle id="out-right" type="source" position={Position.Right} />
          <Handle id="out-left" type="source" position={Position.Left} />
          <Handle id="out-bottom" type="source" position={Position.Bottom} />
          <Handle id="out-top" type="source" position={Position.Top} />
        </>
      ) : (
        <>
          {handle(Position.Bottom, "target", "in-bottom")}
          {handle(Position.Right, "source", "out-right")}
          {handle(Position.Left, "source", "out-left")}
          {handle(Position.Bottom, "source", "out-bottom")}
          {handle(Position.Top, "source", "out-top")}
        </>
      )}
    </article>
  );
}

type TaskFlowData = DependencyGraphNode & { [key: string]: unknown };

/**
 * A task on the dependency layer. Its right handle starts a dependency and its
 * left handle receives one, so an edge reads source → target in the direction
 * the task blocks, reviews, or informs.
 */
function TaskFlowNode({ data, selected }: NodeProps<Node<TaskFlowData>>) {
  const task = data;
  return (
    <article
      className={`task-node ${selected ? "selected" : ""}`}
      aria-label={`${task.title} task`}
    >
      <Handle id="in-left" type="target" position={Position.Left} />
      <div className="task-node-topline">
        <span className="task-node-stage">{task.stage_title}</span>
        <span>{task.workflow_state}</span>
      </div>
      <strong className="task-node-title">{task.title}</strong>
      {/* What the card's latest run is doing, where a person looking at the
          shape of the board can see it without opening the card. */}
      {task.badge === null ? null : (
        <span className={`task-node-badge task-node-badge-${task.badge}`}>
          {task.badge}
        </span>
      )}
      <Handle id="out-right" type="source" position={Position.Right} />
    </article>
  );
}

const nodeTypes = { stage: StageFlowNode, task: TaskFlowNode };

export function GraphView() {
  return (
    <ReactFlowProvider>
      <GraphCanvas />
    </ReactFlowProvider>
  );
}

function StageEmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="graph-view graph-stage-view" aria-label="Stage graph">
      <div className="stage-view-empty" role="status">
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
    </div>
  );
}

function GraphCanvas() {
  const board = useBoard();
  const instance = useReactFlow();
  // The layer is the board's, not the canvas's: switching to the board and back
  // returns to the layer the person left, which is the whole point of a canvas
  // that is one of two projections of the same work.
  const view: GraphLayer = board.graphLayer;
  const setView = board.setGraphLayer;
  const [edgeType, setEdgeType] = useState<CreateEdgeInput["type"]>("blocks");
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const deletion = useRef<string | null>(null);

  const stageGraph: StageGraph | null = useMemo(() => {
    const graph = board.graph;
    if (graph === null) return null;
    return buildStageGraph({
      stageNodes: graph.stage_nodes,
      workNodes: graph.work_nodes,
      runs: graph.runs,
      profiles: board.profiles,
    });
  }, [board.graph, board.profiles]);

  const dependencyGraph: DependencyGraph | null = useMemo(() => {
    const graph = board.graph;
    if (graph === null) return null;
    return buildDependencyGraph({
      stageNodes: graph.stage_nodes,
      workNodes: graph.work_nodes,
      edges: graph.edges,
      runs: graph.runs,
    });
  }, [board.graph]);

  const stageCount = stageGraph?.nodes.length ?? 0;
  const stageKey = stageGraph?.nodes.map((stage) => stage.id).join("|") ?? "";

  useEffect(() => {
    if (stageCount === 0) return;
    const handle = globalThis.setTimeout(() => {
      void instance.fitView({ padding: 0.2, duration: 180 });
    }, 0);
    return () => globalThis.clearTimeout(handle);
  }, [stageKey, stageCount, instance, view]);

  const selectedNodeId = board.selectedNodeId;
  const nodes = useMemo<Node[]>(() => {
    if (view === "dependencies") {
      return (dependencyGraph?.nodes ?? []).map((task) => ({
        id: task.id,
        type: "task",
        position: { x: task.x, y: task.y },
        selected: task.id === selectedNodeId,
        data: task as TaskFlowData,
      }));
    }
    const stages = stageGraph?.nodes ?? [];
    return stages.map((stage, index) => ({
      id: stage.id,
      type: "stage",
      position: stagePosition(index, stages.length),
      selected: stage.id === selectedNodeId,
      data: { ...stage, interactive: false },
    }));
  }, [stageGraph, dependencyGraph, selectedNodeId, view]);

  const edges = useMemo<Edge[]>(() => {
    if (view === "dependencies") {
      return (dependencyGraph?.edges ?? []).map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.source_handle,
        targetHandle: edge.target_handle,
        label: edge.label,
        type: "smoothstep",
        className: edgeStrokeClass(edge.type),
        selected: edge.id === selectedEdgeId,
      }));
    }
    return (stageGraph?.edges ?? []).map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.source_handle,
      targetHandle: edge.target_handle,
      label: edge.label,
      type: "smoothstep",
      className: `stage-edge stage-edge-${edge.direction}`,
    }));
  }, [stageGraph, dependencyGraph, view, selectedEdgeId]);

  // An edge that was deleted, or that a reload no longer draws, cannot stay
  // selected: the popover would be describing a line that is not there.
  const selectedDependency = useMemo(
    () =>
      selectedEdgeId === null
        ? null
        : ((dependencyGraph?.edges ?? []).find(
            (edge) => edge.id === selectedEdgeId,
          ) ?? null),
    [dependencyGraph, selectedEdgeId],
  );

  useEffect(() => {
    if (selectedEdgeId !== null && selectedDependency === null) {
      setSelectedEdgeId(null);
    }
  }, [selectedDependency, selectedEdgeId]);

  const deleteSelectedEdge = useCallback(() => {
    const edgeId = selectedEdgeId;
    if (edgeId === null || deletion.current === edgeId) return;
    // The row stays until the engine answers, so a second Delete in the same
    // breath cannot post the same deletion twice.
    deletion.current = edgeId;
    setSelectedEdgeId(null);
    void board
      .deleteEdge(edgeId)
      .catch(() => undefined)
      .finally(() => {
        deletion.current = null;
      });
  }, [board, selectedEdgeId]);

  /**
   * Delete removes the selected edge. The key is read from the document because
   * a click on an edge focuses an SVG path, and a handler bound to the canvas
   * would never see the key; a field and an open dialog still own their own.
   */
  useEffect(() => {
    if (selectedDependency === null) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName.toLowerCase() === "input" ||
          target.tagName.toLowerCase() === "textarea" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]') !== null) return;
      event.preventDefault();
      deleteSelectedEdge();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selectedDependency, deleteSelectedEdge]);

  /**
   * Drawing on the canvas posts exactly what the inspector's form posts, so an
   * edge made either way is the same edge. `createEdge` refreshes the board once
   * on success, which is what redraws the new line.
   */
  const connect = useCallback(
    (connection: Connection) => {
      if (board.boardId === null) return;
      const input = dependencyInput(
        board.boardId,
        { source: connection.source, target: connection.target },
        edgeType,
      );
      if (input === null) return;
      void board.createEdge(input).catch(() => undefined);
    },
    [board, edgeType],
  );

  if (stageGraph === null) {
    return (
      <StageEmptyState
        title="No board loaded"
        detail="Select a board to see its stages."
      />
    );
  }

  if (stageGraph.nodes.length === 0) {
    return (
      <StageEmptyState
        title="No stages on this board yet"
        detail="Add a stage to give the board a sequence to draw."
      />
    );
  }

  const edgePhrase =
    selectedDependency === null ? null : EDGE_PHRASE[selectedDependency.type];

  return (
    <div className="graph-view graph-stage-view" aria-label="Work graph">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, node) => board.selectNode(node.id)}
        onEdgeClick={(_, edge) => {
          if (view !== "dependencies") return;
          setSelectedEdgeId(edge.id);
        }}
        {...(view === "dependencies" ? { onConnect: connect } : {})}
        nodesConnectable={view === "dependencies"}
        minZoom={0.15}
        maxZoom={1.8}
        fitView
        proOptions={{ hideAttribution: true }}
      >
        <Background color="#e5e3df" gap={20} />
        <Controls showInteractive={false} />
        {/* A board too big for one screen needs a map before it needs a
            scrollbar: the minimap is the only thing that says where the part you
            are looking at sits in the whole. */}
        {nodes.length > 8 ? (
          <MiniMap pannable zoomable ariaLabel="Board overview" />
        ) : null}
        <Panel position="top-left">
          <div className="stage-view-panel">
            <div
              className="graph-view-switch"
              role="group"
              aria-label="Graph layer"
            >
              <button
                type="button"
                className="graph-view-tab"
                aria-pressed={view === "stages"}
                onClick={() => setView("stages")}
              >
                Stages
              </button>
              <button
                type="button"
                className="graph-view-tab"
                aria-pressed={view === "dependencies"}
                onClick={() => setView("dependencies")}
              >
                Dependencies
              </button>
            </div>
            {view === "stages" ? (
              <span>
                <strong>{stageGraph?.nodes.length ?? 0} stages</strong>
                <span>{stageGraph?.edges.length ?? 0} transitions</span>
              </span>
            ) : (
              <>
                <label className="graph-view-edge-type">
                  Draw as
                  <select
                    aria-label="Edge type to draw"
                    value={edgeType}
                    onChange={(event) =>
                      setEdgeType(
                        event.currentTarget.value as CreateEdgeInput["type"],
                      )
                    }
                  >
                    {(
                      Object.keys(EDGE_PHRASE) as CreateEdgeInput["type"][]
                    ).map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="graph-view-hint">
                  {(dependencyGraph?.nodes.length ?? 0) === 0
                    ? "No tasks to draw yet"
                    : "Drag from one task's edge to another"}
                </span>
              </>
            )}
          </div>
        </Panel>
        {selectedDependency === null || edgePhrase === null ? null : (
          <Panel position="bottom-center">
            <div
              className="edge-popover"
              role="group"
              aria-label="Selected dependency"
            >
              <span className="edge-popover-type">
                {selectedDependency.label}
              </span>
              <span className="edge-popover-hint">
                {edgePhrase.outgoing} · press Delete to remove
              </span>
              <button
                type="button"
                className="button secondary edge-popover-delete"
                onClick={deleteSelectedEdge}
              >
                <Trash2 size={14} aria-hidden="true" />
                Delete edge
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="Deselect edge"
                onClick={() => setSelectedEdgeId(null)}
              >
                ×
              </button>
            </div>
          </Panel>
        )}
      </ReactFlow>
    </div>
  );
}
