"use client";
import type { Comment, Run, WorkNode } from "@work-graph/contracts";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { useBoard } from "./board-context";
import { NodeQuestionPanel } from "./node-question-panel";

/** A run that will still do something, so a fresh request would wait for the next one. */
const ACTIVE_STATUSES: readonly Run["status"][] = [
  "queued",
  "starting",
  "running",
  "paused",
  "review",
  "completing",
  "waiting_input",
  "waiting_approval",
];

function activeRunFor(runs: readonly Run[], nodeId: string): Run | null {
  const mine = runs.filter(
    (run) => run.node_id === nodeId && ACTIVE_STATUSES.includes(run.status),
  );
  return mine.at(-1) ?? null;
}

/**
 * A request is delivered only when the run that read it concluded. A run that was
 * cancelled or failed carried the text but acted on none of it, so the request reads
 * as waiting rather than done.
 */
function delivered(comment: Comment): boolean {
  return (
    comment.read_by_run_id !== null &&
    comment.read_by_run_status === "completed"
  );
}

function shortTime(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  return at.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The card's thread: what was asked after the card was scoped, and which run
 * read each request.
 *
 * A request is appended rather than edited into the goal, so the record of what
 * each run was told survives the next request. Sending one starts the run that
 * carries it, or says plainly that a live run is already in the way.
 */
export function NodeThreadPanel({
  node,
  draft,
  onDraftChange,
}: {
  node: WorkNode;
  /**
   * The request being written. It is controlled by the workspace so that opening
   * another tab and coming back does not throw away what was typed.
   */
  draft: string;
  onDraftChange: (next: string) => void;
}) {
  const board = useBoard();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await api.nodeComments(node.id);
      setComments(payload.comments);
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : "The thread could not be read.",
      );
    }
  }, [node.id]);

  useEffect(() => {
    setComments(null);
    setNotice(null);
    setFailure(null);
    void load();
  }, [load]);

  // A run that read a request changes this list without the operator touching
  // it, so the panel follows the board's runs as they settle.
  const settledRuns = board.graph?.runs.filter(
    (run) => run.node_id === node.id && run.status === "completed",
  ).length;
  useEffect(() => {
    if (settledRuns === undefined) return;
    void load();
  }, [settledRuns, load]);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const body = draft.trim();
    if (body.length === 0 || pending) return;
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      await api.postComment(node.id, body);
      onDraftChange("");
      await load();
      const live = activeRunFor(board.graph?.runs ?? [], node.id);
      if (live !== null) {
        // The live run already compiled its brief, so this request is for the
        // next one, and saying so is the difference between "sent" and "queued".
        setNotice(
          `Saved. Run #${live.id} is already running, so this waits for the next one.`,
        );
        return;
      }
      const run = await board.startRun(node.id);
      setNotice(`Sent. Run #${run.id} will read it.`);
      await load();
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "The request could not be sent.";
      setFailure(message);
    } finally {
      setPending(false);
    }
  }

  // Only a request can wait for a run. An answer is what a run wrote, and a notice
  // is the engine's record of one ending; counting either made a card with six
  // answers and nothing pending say "6 waiting".
  const waiting = comments?.filter(
    (comment) => comment.kind === "request" && !delivered(comment),
  );

  return (
    <div className="inspector-body thread-panel">
      <div className="thread-heading">
        <span className="inspector-section-title">Requests</span>
        {waiting !== undefined && waiting.length > 0 ? (
          <span
            className="thread-waiting"
            title="The next run is told every request no run has read yet."
          >
            Next run receives {waiting.length}
          </span>
        ) : null}
      </div>

      <p className="thread-hint">
        A request is added to the card, not written over it. The next run is
        told what you asked, and the thread keeps who asked and when.
      </p>

      <form
        className="thread-composer"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label>
          Ask for a change
          <textarea
            rows={3}
            value={draft}
            placeholder="Add the draft comment beside the review, and leave the .err files out."
            onChange={(event) => onDraftChange(event.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={pending || draft.trim().length === 0}>
          {pending ? "Sending…" : "Send and run"}
        </button>
      </form>

      {failure === null ? null : (
        <p className="thread-failure" role="status">
          {failure}
        </p>
      )}
      {notice === null ? null : (
        <p className="thread-notice" role="status">
          {notice}
        </p>
      )}

      {comments === null ? (
        <p className="thread-empty">Reading the thread…</p>
      ) : comments.length === 0 ? (
        <p className="thread-empty">
          No requests yet. The goal above is all this card has been told.
        </p>
      ) : (
        <ol className="thread-list">
          {[...comments].reverse().map((comment) => (
            <li key={comment.id} className="thread-entry">
              <div className="thread-meta">
                <span className="thread-author">
                  {comment.author === "human"
                    ? "You"
                    : comment.kind === "notice"
                      ? "Engine"
                      : "Agent"}
                </span>
                <span className="thread-time">
                  {shortTime(comment.created_at)}
                </span>
                {comment.kind === "request" ? (
                  <span
                    className={
                      delivered(comment)
                        ? "thread-state"
                        : "thread-state waiting"
                    }
                  >
                    {comment.read_by_run_id === null
                      ? "waiting for the next run"
                      : delivered(comment)
                        ? `read by run #${comment.read_by_run_id}`
                        : `read by run #${comment.read_by_run_id} · ${comment.read_by_run_status} — this waits for the next run`}
                  </span>
                ) : comment.kind === "notice" ? (
                  // The engine saying a run ended without answering. Without it the
                  // thread stops at the request and the card looks like it is still
                  // thinking — which is exactly how a reclaimed run reads.
                  <span className="thread-state waiting">
                    run #{comment.run_id} ended without an answer
                  </span>
                ) : (
                  // A run's answer, in the thread beside the request it answered.
                  // It is not a request and nothing will read it as one.
                  <span className="thread-state">
                    answer from run #{comment.run_id}
                  </span>
                )}
              </div>
              <p className="thread-body">{comment.body}</p>
            </li>
          ))}
        </ol>
      )}

      <NodeQuestionPanel node={node} />
    </div>
  );
}
