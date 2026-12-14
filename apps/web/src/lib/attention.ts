import type {
  Interaction,
  Run,
  StageNode,
  WorkNode,
} from "@work-graph/contracts";
import { isTerminalRunStatus } from "./view-model";

/**
 * Attention is derived, never stored. Every item is a projection of a run or
 * an interaction that already exists, so two surfaces cannot disagree about
 * whether something needs a human.
 *
 * An item carries structure, not sentences: the inbox composes the copy.
 */
export type AttentionKind =
  | "needs_approval"
  | "needs_input"
  | "failed_retriable"
  | "advance_pending"
  | "completed_unseen";

export interface AttentionItem {
  readonly id: string;
  readonly kind: AttentionKind;
  readonly node_id: string;
  readonly node_title: string;
  readonly run_id: number;
  readonly request_title: string | null;
  readonly request_prompt: string | null;
  readonly retry_reason: string | null;
  readonly attempt: number;
  /**
   * The state a card is waiting to enter. Only `advance_pending` items carry
   * one, and it is what the batch action proposes — the inbox never invents a
   * destination, it repeats the one the lane named.
   */
  readonly advance_to_state: string | null;
}

export interface AttentionInput {
  readonly runs: readonly Run[];
  readonly interactions: readonly Interaction[];
  readonly nodes: readonly (WorkNode | StageNode)[];
  /** The open node is being looked at, so its completion is not unseen. */
  readonly selectedNodeId: string | null;
  /** Local acknowledgements; they are never persisted as a second status. */
  readonly acknowledgedRunIds: readonly number[];
  /** ISO timestamp used to judge whether a live run is still plausible. */
  readonly now: string;
}

/**
 * A completion older than this is history, not a notification. Without a
 * bound, every board with history refills the inbox on each load, because
 * acknowledgements are deliberately not persisted.
 */
const COMPLETION_WINDOW_MS = 24 * 60 * 60 * 1_000;

const KIND_ORDER: Record<AttentionKind, number> = {
  needs_approval: 0,
  needs_input: 1,
  failed_retriable: 2,
  // A card waiting at a gate is work in progress, not news: it sits behind the
  // things that cannot proceed at all, and ahead of a completion nobody has read.
  advance_pending: 3,
  completed_unseen: 4,
};

/**
 * A live status whose lease expired belongs to an executor that stopped
 * reporting. Its waiting interaction cannot be answered into a dead run, so it
 * is hidden here and the reclaimed run surfaces as retryable instead.
 */
function isStaleRun(run: Run, now: string): boolean {
  return run.lease_expires_at !== null && run.lease_expires_at < now;
}

/**
 * Only the newest attempt per node decides attention. An older failure that a
 * retry already superseded must not keep asking for a retry.
 */
function latestRunByNode(runs: readonly Run[]): Map<string, Run> {
  const latest = new Map<string, Run>();
  for (const run of runs) {
    const current = latest.get(run.node_id);
    if (current === undefined || run.id > current.id) {
      latest.set(run.node_id, run);
    }
  }
  return latest;
}

function isRecentlyFinished(run: Run, nowMs: number): boolean {
  if (run.ended_at === null) return false;
  const endedAt = Date.parse(run.ended_at);
  return !Number.isNaN(endedAt) && endedAt >= nowMs - COMPLETION_WINDOW_MS;
}

/**
 * A card the engine parked at a gate. The supervisor writes this note when a
 * finished run's lane names a next state that asks for approval, so the note is
 * the engine's own record that the work is done and only the move is missing.
 */
function advanceNote(
  node: WorkNode | StageNode,
): { readonly run_id: number; readonly to_state: string } | null {
  if (node.kind !== "work") return null;
  const metadata = node.metadata;
  if (metadata === null) return null;
  const note = metadata.advance_pending;
  if (typeof note !== "object" || note === null || Array.isArray(note))
    return null;
  const record = note as Record<string, unknown>;
  const runId = record.run_id;
  const toState = record.to_state;
  if (typeof runId !== "number" || typeof toState !== "string") return null;
  return { run_id: runId, to_state: toState };
}

export function deriveAttention(input: AttentionInput): AttentionItem[] {
  const nowMs = Date.parse(input.now);
  const titles = new Map(input.nodes.map((node) => [node.id, node.title]));
  const latest = latestRunByNode(input.runs);
  const acknowledged = new Set(input.acknowledgedRunIds);

  const waitingByRun = new Map<number, Interaction[]>();
  for (const interaction of input.interactions) {
    if (interaction.status !== "waiting") continue;
    const bucket = waitingByRun.get(interaction.run_id);
    if (bucket === undefined)
      waitingByRun.set(interaction.run_id, [interaction]);
    else bucket.push(interaction);
  }

  const items: AttentionItem[] = [];
  for (const run of latest.values()) {
    const base = {
      node_id: run.node_id,
      node_title: titles.get(run.node_id) ?? run.node_id,
      run_id: run.id,
      attempt: run.attempt,
      retry_reason: run.retry_reason,
    };

    // A waiting question or approval on a live, non-stale run needs a human.
    if (!isTerminalRunStatus(run.status) && !isStaleRun(run, input.now)) {
      for (const interaction of waitingByRun.get(run.id) ?? []) {
        items.push({
          ...base,
          id: `interaction:${interaction.id}`,
          kind:
            interaction.type === "approval" ? "needs_approval" : "needs_input",
          request_title: interaction.request.title,
          request_prompt: interaction.request.prompt,
          advance_to_state: null,
        });
      }
      continue;
    }

    // A reclaimed run lost its executor, and an unclassifiable failure leaves
    // the retry decision to a human: both are offered as retryable.
    if (
      run.status === "reclaimed" ||
      (run.status === "failed" &&
        (run.retryability === "retriable" ||
          run.retryability === "retriable_with_changes" ||
          run.retryability === "unknown"))
    ) {
      items.push({
        ...base,
        id: `failed:${run.id}`,
        kind: "failed_retriable",
        request_title: null,
        request_prompt: null,
        advance_to_state: null,
      });
      continue;
    }

    if (
      run.status === "completed" &&
      run.node_id !== input.selectedNodeId &&
      !acknowledged.has(run.id) &&
      isRecentlyFinished(run, nowMs)
    ) {
      items.push({
        ...base,
        id: `completed:${run.id}`,
        kind: "completed_unseen",
        request_title: null,
        request_prompt: null,
        advance_to_state: null,
      });
    }
  }

  // A parked advance is not a run to read about: the work finished, and the only
  // thing left is a move a person has to approve. It comes from the node's own
  // metadata rather than from the newest run, because the note outlives the run
  // that wrote it and is cleared only by the move.
  for (const node of input.nodes) {
    const note = advanceNote(node);
    if (note === null) continue;
    items.push({
      id: `advance:${node.id}`,
      kind: "advance_pending",
      node_id: node.id,
      node_title: node.title,
      run_id: note.run_id,
      attempt: latest.get(node.id)?.attempt ?? 0,
      request_title: null,
      request_prompt: null,
      retry_reason: null,
      advance_to_state: note.to_state,
    });
  }

  return items.sort(
    (left, right) =>
      KIND_ORDER[left.kind] - KIND_ORDER[right.kind] ||
      left.node_title.localeCompare(right.node_title),
  );
}
