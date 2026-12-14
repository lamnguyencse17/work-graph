"use client";
import "@/app/board.css";

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import type { WorkNode } from "@work-graph/contracts";
import { GripVertical, Plus, Settings2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBoard } from "./board-context";
import { ColumnGuide } from "./column-guide";
import { AddTaskDialog, DeleteTaskDialog } from "./create-dialogs";
import { NodeCard } from "./node-card";
import { boardDefaultsOf } from "@/lib/board-defaults";
import { CreateStageDialog } from "./stage-settings";
import {
  groupWorkNodesByStage,
  hasRunHistory,
  platformLabel,
  summarizeColumn,
  type StageGroup,
} from "@/lib/view-model";

/** Which edges of the board hide something, given its scroll metrics. */
export function scrollEdges(metrics: {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
}): { left: boolean; right: boolean } {
  const hidden = metrics.scrollWidth - metrics.clientWidth;
  return {
    left: metrics.scrollLeft > 4,
    right: hidden - metrics.scrollLeft > 4,
  };
}

function nodeCountLabel(count: number): string {
  return count === 1 ? "1 node" : `${count} nodes`;
}

/**
 * A card as it reads, without any drag machinery.
 *
 * The same face is drawn in the lane and in the drag overlay: what the person
 * carries has to be the card they picked up, or the drag is a second guess.
 */
function CardFace({ node }: { node: WorkNode }) {
  const board = useBoard();
  const run =
    board.graph?.runs.find((item) => item.id === node.last_run_id) ?? null;
  const stage = board.graph?.stage_nodes.find(
    (item) => item.id === node.stage_node_id,
  );
  // The engine resolves node, then stage, then board; the card names the profile
  // that resolution lands on, and says which layer supplied it.
  const stageExecutorId =
    stage?.stage.default_executor_profile_id ??
    boardDefaultsOf(board.graph)?.executorProfileId ??
    null;
  const inheritedExecutor =
    node.executor_profile_id === null && node.executor_platform === null
      ? board.profiles.find((profile) => profile.id === stageExecutorId)
      : undefined;
  const executorName =
    board.profiles.find((profile) => profile.id === node.executor_profile_id)
      ?.name ??
    (node.executor_platform === null
      ? (board.profiles.find((profile) => profile.id === stageExecutorId)
          ?.name ?? "unassigned")
      : platformLabel(node.executor_platform));

  // The reviewer the engine will actually resolve, in the engine's own order:
  // the node, then the stage, then the board (packages/workflow/src/resolution.ts
  // `resolveReviewer`). A card that says "no review gate" while a reviewer runs is
  // reporting the node's flag rather than the fact — so the card names the reviewer.
  const reviewerProfileId =
    node.reviewer_profile_id ??
    stage?.stage.default_reviewer_profile_id ??
    boardDefaultsOf(board.graph)?.reviewerProfileId ??
    null;
  const reviewerName =
    reviewerProfileId === null
      ? null
      : (board.profiles.find((profile) => profile.id === reviewerProfileId)
          ?.name ?? null);

  return (
    <NodeCard
      node={node}
      run={run}
      selected={board.selectedNodeId === node.id}
      onSelect={() => board.selectNode(node.id)}
      inheritedExecutor={
        inheritedExecutor && stage
          ? { name: inheritedExecutor.name, stageTitle: stage.title }
          : null
      }
      executorName={executorName}
      reviewerName={reviewerName}
      canDecompose={
        node.allow_decompose_override ??
        stage?.stage.policy.allow_decompose ??
        board.graph?.board?.allow_decompose ??
        false
      }
    />
  );
}

/**
 * A card in its lane, and the thing the person picks up.
 *
 * The dragged card is drawn by the overlay rather than by translating this
 * element: a lane scrolls, so a transform inside it is clipped by the lane's own
 * box and the next column paints straight over the card the person is carrying.
 */
function DraggableNode({
  node,
  onDelete,
}: {
  node: WorkNode;
  onDelete: (node: WorkNode, hasRuns: boolean) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `node:${node.id}`,
    data: { nodeId: node.id },
  });
  const board = useBoard();

  return (
    <div
      ref={setNodeRef}
      className={`draggable-node ${isDragging ? "dragging" : ""}`}
    >
      {/* The drag sensor sits on the grip, not on the card: a touch that starts on
          the card body is a scroll of the lane, and a vertical swipe used to pick
          the card up instead of moving the list. The grip keeps `attributes`, so
          the keyboard affordance is unchanged. */}
      <button
        type="button"
        className="drag-handle"
        aria-label={`Drag ${node.title}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="card-delete"
        aria-label={`Delete task ${node.title}`}
        onClick={() =>
          onDelete(node, hasRunHistory(node, board.graph?.runs ?? []))
        }
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
      <CardFace node={node} />
    </div>
  );
}

function StageLane({
  group,
  onEdit,
  onAddTask,
  onDeleteNode,
}: {
  group: StageGroup;
  onEdit: () => void;
  onAddTask: () => void;
  onDeleteNode: (node: WorkNode, hasRuns: boolean) => void;
}) {
  const board = useBoard();
  const stage = group.stage;
  const { setNodeRef, isOver } = useDroppable({
    id: `stage:${stage?.id ?? ""}`,
  });
  if (stage === null) return null;
  const summary = summarizeColumn(group.nodes, board.graph?.runs ?? []);
  // One guide text for the lane and the settings panel: the lane clamps it to
  // two lines until Show more, the settings form edits the whole thing.
  const guide =
    stage.stage.guide_markdown || stage.body || stage.stage.description;

  return (
    <section
      ref={setNodeRef}
      className={`board-column ${isOver ? "drop-target" : ""}`}
      data-stage-id={stage.id}
      aria-label={stage.title}
    >
      <header className="column-header">
        <div className="stage-heading">
          <h2>{stage.title}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label={`Settings for ${stage.title}`}
            onClick={onEdit}
          >
            <Settings2 size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="column-meta">
          <span>{nodeCountLabel(summary.total)}</span>
          {/* A lane with a limit says how full it is, in the place the person
              already looks to see how many cards it holds. Over the limit is the
              number the limit exists to show, so it is marked rather than hidden. */}
          {stage.stage.policy.wip_limit === null ? null : (
            <span
              className={`wip-count ${
                summary.total > stage.stage.policy.wip_limit ? "over" : ""
              }`}
              title={`This lane is limited to ${stage.stage.policy.wip_limit} cards`}
            >
              {summary.total} / {stage.stage.policy.wip_limit}
            </span>
          )}
          <div className="column-summary" aria-label="Column status summary">
            {summary.active > 0 ? (
              <span className="active">{summary.active} active</span>
            ) : null}
            {summary.waiting > 0 ? (
              <span className="waiting">{summary.waiting} waiting</span>
            ) : null}
            {summary.failed > 0 ? (
              <span className="failed">{summary.failed} failed</span>
            ) : null}
            {summary.retries > 0 ? (
              // History, not state: a lane that finished its work does not read
              // as broken because its cards took attempts to get there.
              <span title="Failed attempts in this lane's history">
                {summary.retries} {summary.retries === 1 ? "retry" : "retries"}
              </span>
            ) : null}
          </div>
        </div>
      </header>
      {/* The guide is the stage's instruction to the agent. It earns its space in
          a lane with nothing in it, where it answers "what belongs here"; above a
          card it is three lines of policy prose the reader did not ask for. */}
      {group.nodes.length === 0 && guide.trim().length !== 0 ? (
        <ColumnGuide text={guide} />
      ) : null}
      <div className="column-cards">
        {group.nodes.map((node) => (
          <DraggableNode key={node.id} node={node} onDelete={onDeleteNode} />
        ))}
        {group.nodes.length === 0 ? (
          <div className="column-empty">Drop a node here</div>
        ) : null}
      </div>
      <footer className="column-footer">
        <button
          type="button"
          className="add-task"
          aria-label={`Add task to ${stage.title}`}
          onClick={onAddTask}
        >
          <Plus size={14} aria-hidden="true" />
          Add task
        </button>
      </footer>
    </section>
  );
}

function BetweenStagesRail({
  group,
  onDeleteNode,
}: {
  group: StageGroup;
  onDeleteNode: (node: WorkNode, hasRuns: boolean) => void;
}) {
  return (
    <section
      className="board-column interstitial"
      data-stage-id="interstitial"
      aria-label="Between stages"
    >
      <header className="column-header">
        <div className="stage-heading">
          <h2>Between stages</h2>
        </div>
        <div className="column-meta">
          <span>{nodeCountLabel(group.nodes.length)}</span>
        </div>
      </header>
      <div className="column-guide">Work that does not belong to a stage.</div>
      <div className="column-cards">
        {group.nodes.map((node) => (
          <DraggableNode key={node.id} node={node} onDelete={onDeleteNode} />
        ))}
        {group.nodes.length === 0 ? (
          <div className="column-empty">Work with no stage lands here</div>
        ) : null}
      </div>
    </section>
  );
}

/** The last thing on the trail: a lane-shaped control, always in reach. */
function AddStageButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="add-stage"
      aria-label="Add stage"
      onClick={onClick}
    >
      <Plus size={18} aria-hidden="true" />
      <span className="add-stage-label">Add stage</span>
      <span className="add-stage-hint">
        Name it, then say what belongs here
      </span>
    </button>
  );
}

export function BoardView() {
  const board = useBoard();
  const [creatingStage, setCreatingStage] = useState(false);
  const [addingTaskTo, setAddingTaskTo] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    node: WorkNode;
    hasRuns: boolean;
  } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  // A board wider than the window hides whole lanes behind nothing at all: macOS
  // draws its scrollbar only after you have already scrolled. The edges say so.
  const measureEdges = useCallback(() => {
    const node = scroller.current;
    if (node === null) return;
    setEdges(scrollEdges(node));
  }, []);

  useEffect(() => {
    measureEdges();
  }, [measureEdges, board.graph?.stage_nodes.length]);

  useEffect(() => {
    const node = scroller.current;
    if (node === null) return;
    node.addEventListener("scroll", measureEdges, { passive: true });
    // jsdom has no ResizeObserver; the scroll listener alone is enough there.
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measureEdges);
    observer?.observe(node);
    return () => {
      node.removeEventListener("scroll", measureEdges);
      observer?.disconnect();
    };
  }, [measureEdges]);

  const [carried, setCarried] = useState<WorkNode | null>(null);

  function dragEnd(event: DragEndEvent) {
    setCarried(null);
    const nodeId: unknown = event.active.data.current?.nodeId;
    const target = event.over?.id;
    if (
      typeof nodeId !== "string" ||
      typeof target !== "string" ||
      !target.startsWith("stage:")
    )
      return;
    const stageId = target.slice("stage:".length);
    const node = board.graph?.work_nodes.find((item) => item.id === nodeId);
    const stage = board.graph?.stage_nodes.find((item) => item.id === stageId);
    if (
      node === undefined ||
      stage === undefined ||
      node.stage_node_id === stageId
    )
      return;
    if (node.last_run_id === null) {
      board.selectNode(node.id);
      return;
    }
    void board
      .transitionNode(node.id, {
        run_id: node.last_run_id,
        proposed_state: stage.workflow_state,
        summary: `Move to ${stage.title}`,
        evidence: [],
        completed_checks: [],
        unresolved_risks: [],
        approval_request: null,
      })
      .catch(() => undefined);
  }

  if (board.graph === null) return null;
  const graph = board.graph;
  const groups = groupWorkNodesByStage(graph.stage_nodes, graph.work_nodes);
  const taskStage =
    addingTaskTo === null
      ? null
      : (graph.stage_nodes.find((stage) => stage.id === addingTaskTo) ?? null);
  const hasStages = graph.stage_nodes.length > 0;

  return (
    <>
      <div
        className="board-scroll"
        data-edge-left={edges.left}
        data-edge-right={edges.right}
      >
        <DndContext
          sensors={sensors}
          onDragStart={(event) => {
            const nodeId: unknown = event.active.data.current?.nodeId;
            setCarried(
              typeof nodeId === "string"
                ? (graph.work_nodes.find((item) => item.id === nodeId) ?? null)
                : null,
            );
          }}
          onDragCancel={() => setCarried(null)}
          onDragEnd={dragEnd}
        >
          <div className="board-view" aria-label="Kanban board" ref={scroller}>
            {hasStages ? null : (
              <div className="board-empty">
                <p>
                  This board has no stages yet. Add the first stage to decide
                  what work looks like here.
                </p>
              </div>
            )}
            {groups.map((group) =>
              group.stage === null ? (
                <BetweenStagesRail
                  key="interstitial"
                  group={group}
                  onDeleteNode={(node, hasRuns) =>
                    setPendingDelete({ node, hasRuns })
                  }
                />
              ) : (
                <StageLane
                  key={group.stage.id}
                  group={group}
                  onEdit={() => board.selectNode(group.stage?.id ?? null)}
                  onAddTask={() => setAddingTaskTo(group.stage?.id ?? null)}
                  onDeleteNode={(node, hasRuns) =>
                    setPendingDelete({ node, hasRuns })
                  }
                />
              ),
            )}
            <AddStageButton onClick={() => setCreatingStage(true)} />
          </div>
          {/* The card follows the pointer from outside every lane's scroll box,
              so a column can no longer paint over it mid-drag. */}
          <DragOverlay dropAnimation={null} zIndex={60}>
            {carried === null ? null : (
              <div className="drag-overlay">
                <CardFace node={carried} />
              </div>
            )}
          </DragOverlay>
        </DndContext>
      </div>
      {creatingStage && (
        <CreateStageDialog
          boardId={graph.board.id}
          onClose={() => setCreatingStage(false)}
          onCreate={board.createStage}
        />
      )}
      {taskStage !== null && (
        <AddTaskDialog
          boardId={graph.board.id}
          stages={[taskStage]}
          initialStageId={taskStage.id}
          onClose={() => setAddingTaskTo(null)}
          onCreate={board.createNode}
        />
      )}
      {pendingDelete !== null && (
        <DeleteTaskDialog
          title={pendingDelete.node.title}
          hasRuns={pendingDelete.hasRuns}
          onClose={() => setPendingDelete(null)}
          onConfirm={() =>
            board.deleteNode(pendingDelete.node.id, {
              archive: pendingDelete.hasRuns,
            })
          }
          onPurge={() => board.purgeNode(pendingDelete.node.id)}
        />
      )}
    </>
  );
}
