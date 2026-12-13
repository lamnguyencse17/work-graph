"use client";

import type { WorkNode, Run } from "@work-graph/contracts";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  GitPullRequest,
  RotateCcw,
  Split,
  UserCheck,
} from "lucide-react";
import { humanActionLabel, humanActionNote } from "@/lib/human-action";

/**
 * The next lane the engine could not enter on its own, when there is one. Read
 * defensively: the metadata is a record the engine writes, and a card must render
 * without it.
 */
function advancePending(
  node: WorkNode,
  run: Run | null,
): { to_title: string; run_id: number } | null {
  const meta = (node.metadata ?? {}) as Record<string, unknown>;
  const pending = meta.advance_pending;
  if (pending === null || typeof pending !== "object") return null;
  const note = pending as Record<string, unknown>;
  if (note.from_stage !== node.stage_node_id) return null;
  if (run === null || run.status !== "completed" || run.id !== note.run_id) {
    return null;
  }
  return {
    to_title:
      typeof note.to_title === "string" ? note.to_title : "the next lane",
    run_id: typeof note.run_id === "number" ? note.run_id : run.id,
  };
}

export function NodeCard({
  node,
  run,
  selected,
  onSelect,
  inheritedExecutor,
  executorName = "unassigned",
  reviewerName = null,
  canDecompose = false,
}: {
  node: WorkNode;
  run: Run | null;
  selected: boolean;
  onSelect: () => void;
  inheritedExecutor?: { name: string; stageTitle: string } | null;
  executorName?: string;
  /** The reviewer the engine resolves for this card, whatever the card's flag says. */
  reviewerName?: string | null;
  /** The pickup may split this card into children. */
  canDecompose?: boolean;
}) {
  const waiting =
    run?.status === "waiting_input" || run?.status === "waiting_approval";
  const failed =
    run?.status === "failed" ||
    run?.status === "cancelled" ||
    run?.status === "reclaimed";
  const active =
    run !== null && !waiting && !failed && run.status !== "completed";
  const advance = advancePending(node, run);
  const handoff = humanActionNote(node, run);

  return (
    <button
      type="button"
      className={`node-card ${selected ? "selected" : ""} ${waiting ? "waiting" : ""}`}
      onClick={onSelect}
      data-node-id={node.id}
      aria-pressed={selected}
    >
      <span className="node-card-topline">
        {waiting ? (
          <AlertCircle size={15} aria-label="Needs attention" />
        ) : null}
        {failed ? <RotateCcw size={15} aria-label="Retry available" /> : null}
        {active ? <span className="activity-dot" aria-label="Active" /> : null}
      </span>
      <span className="node-title" title={node.title}>
        {node.title}
      </span>
      {node.body.length > 0 ? (
        // A card is a button, so a ticket URL cannot be a link here. It is named
        // by its key and carries the whole address in its title instead of
        // wrapping a long address across three clamped lines.
        <span className="node-body" title={node.body}>
          {bodySummary(node.body)}
        </span>
      ) : null}
      <span className="node-meta">
        <span>
          <Bot size={13} /> {inheritedExecutor?.name ?? executorName}
          {inheritedExecutor ? (
            <span
              className="executor-provenance"
              title={`No executor on this task; the ${inheritedExecutor.stageTitle} stage supplies it`}
            >
              via {inheritedExecutor.stageTitle}
            </span>
          ) : null}
        </span>
        <span className="model-label">
          {node.model_override ?? "default model"}
        </span>
      </span>
      <span className="node-card-footer">
        {canDecompose ? (
          <span className="card-decompose">
            <Split size={13} /> may split
          </span>
        ) : null}
        {reviewerName !== null ? (
          <span title={`Every run on this task is reviewed by ${reviewerName}`}>
            <UserCheck size={13} /> reviewed by {reviewerName}
          </span>
        ) : node.review_required ? (
          <span>
            <UserCheck size={13} /> Reviewer required
          </span>
        ) : (
          <span>
            <GitPullRequest size={13} /> no reviewer assigned
          </span>
        )}
        <span
          className={`run-state ${failed ? "failed" : waiting ? "waiting" : active ? "active" : ""}`}
        >
          {failed ? (
            <AlertCircle size={12} />
          ) : run?.status === "completed" ? (
            <CheckCircle2 size={12} />
          ) : null}
          {run?.status ?? "no run"}
        </span>
      </span>
      {handoff === null ? null : (
        <span
          className="card-handoff"
          title={`Run ${handoff.run_id} stopped: ${handoff.instruction || "a person is needed"}. Open the task, take the step, then run it again.`}
        >
          {humanActionLabel(handoff.kind)}
          {handoff.host === null ? null : ` · ${handoff.host}`}
        </span>
      )}
      {advance === null ? null : (
        <span
          className="card-advance"
          title={`Run ${advance.run_id} finished. ${advance.to_title} needs your approval, so the card stays here until you move it.`}
        >
          ready for {advance.to_title}
        </span>
      )}
      {failed ? (
        <span className="retry-line">
          {run.retryability} {run.retry_reason ? `- ${run.retry_reason}` : ""}
        </span>
      ) : null}
    </button>
  );
}

/**
 * A card's body, with a long ticket address reduced to the key a reader scans
 * for. The full text stays in the title attribute.
 */
function bodySummary(body: string): string {
  const jira = body.match(/https?:\/\/[^\s]*\/browse\/([A-Z][A-Z0-9_]+-\d+)/);
  if (jira !== null) return `JIRA · ${jira[1]}`;
  return body;
}
