"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  Handle,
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
import "@/app/graph-view.css";
import { useBoard } from "./board-context";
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
  type DependencyGraph,
  type DependencyGraphNode,
} from "@/lib/dependency-graph";
import type { CreateEdgeInput } from "@/lib/types";

type StageFlowData = StageGraphNode & { [key: string]: unknown };

function StageFlowNode({ data, selected }: NodeProps<Node<StageFlowData>>) {
  const stage = data;
  const counts = stage.summary;
  return (
    <article
      className={`stage-node ${selected ? "selected" : ""}`}
      aria-label={`${stage.title} stage`}
    >
      <Handle id="in-left" type="target" position={Position.Left} />
      <Handle id="in-right" type="target" position={Position.Right} />
      <Handle id="in-top" type="target" position={Position.Top} />
      <div className="stage-node-topline">
        <span className="stage-node-order">Stage {stage.order + 1}</span>
        <span>{stage.workflow_state}</span>
      </div>
      <strong className="stage-node-title">{stage.title}</strong>
      <div className="stage-node-counts">
        <span className="stage-count stage-count-total">
          {counts.total} total
        </span>
        <span className="stage-count stage-count-active">
          {counts.active} active
        </span>
        <span className="stage-count stage-count-waiting">
          {counts.waiting} waiting
        </span>
        <span className="stage-count stage-count-failed">
          {counts.failed} failed
        </span>
        <span className="stage-count stage-count-retries">
          {counts.retries} retries
        </span>
      </div>
      <div className="stage-node-footer">
        <span className="stage-node-wip">
          {stage.wip_limit === null ? "No WIP limit" : `WIP ${stage.wip_limit}`}
        </span>
        <span className="stage-node-executor">
          {stage.executor_name ?? "No executor"}
        </span>
      </div>
      <Handle id="in-bottom" type="target" position={Position.Bottom} />
      <Handle id="out-right" type="source" position={Position.Right} />
      <Handle id="out-left" type="source" position={Position.Left} />
      <Handle id="out-bottom" type="source" position={Position.Bottom} />
      <Handle id="out-top" type="source" position={Position.Top} />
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
  const [view, setView] = useState<"stages" | "dependencies">("stages");
  const [edgeType, setEdgeType] = useState<CreateEdgeInput["type"]>("blocks");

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
      data: stage as StageFlowData,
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
        className: "dependency-edge",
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
  }, [stageGraph, dependencyGraph, view]);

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

  return (
    <div className="graph-view graph-stage-view" aria-label="Work graph">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, node) => board.selectNode(node.id)}
        {...(view === "dependencies" ? { onConnect: connect } : {})}
        nodesConnectable={view === "dependencies"}
        minZoom={0.15}
        maxZoom={1.8}
        fitView
        proOptions={{ hideAttribution: true }}
      >
        <Background color="#e5e3df" gap={20} />
        <Controls showInteractive={false} />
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
      </ReactFlow>
    </div>
  );
}
