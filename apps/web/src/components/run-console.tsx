"use client";

import type { Event, Run, WorkNode } from "@work-graph/contracts";
import { useEffect, useRef, useState } from "react";

/** How far from the bottom counts as "still reading the tail". */
const TAIL_THRESHOLD_PX = 40;
import { ApiError, api } from "../lib/api";
import {
  appliedCommandId,
  buildConsoleEntries,
  consoleSummary,
  derivedRunStatus,
  eventSummary,
  formatSilence,
  mergeRunEvents,
  runLiveness,
  steerCapabilityReason,
  usageEntries,
} from "../lib/run-events";
import { useBoard } from "./board-context";

import { openBoardStream, type StreamSubscriber } from "../lib/board-stream";
import { useNow } from "@/lib/use-now";

export { openBoardStream, type StreamSubscriber };

function commandKey(kind: string, runId: number): string {
  return `${kind}_${runId}_${Date.now().toString(36)}`;
}

function terminalStatus(status: Run["status"] | null): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "reclaimed"
  );
}

export function RunConsole({
  node,
  subscribe = openBoardStream,
}: {
  readonly node: WorkNode;
  readonly subscribe?: StreamSubscriber;
}) {
  const board = useBoard();
  // Every attempt on this card, newest first: a retried task keeps its history, and a
  // person comparing a failed attempt with the retry that worked is the reason the
  // engine stores both.
  const attempts = (board.graph?.runs ?? [])
    .filter((candidate) => candidate.node_id === node.id)
    .sort((left, right) => right.id - left.id);
  // The newest run is what a person arrives for; an older one is chosen deliberately.
  const [chosenRunId, setChosenRunId] = useState<number | null>(null);
  const run =
    attempts.find((candidate) => candidate.id === chosenRunId) ??
    attempts[0] ??
    null;
  const [events, setEvents] = useState<Event[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // An interrupt has no command id to report: it cancels the run. Only a steer is
  // stored, so only a steer can be presented as a command awaiting the executor.
  const [accepted, setAccepted] = useState<
    | { readonly kind: "steer"; readonly id: number }
    | { readonly kind: "interrupt" }
    | null
  >(null);

  const boardId = board.boardId;
  const runId = run?.id ?? null;
  useEffect(() => {
    if (boardId === null || runId === null) return;
    setEvents([]);
    return subscribe(boardId, (event) => {
      setEvents((current) => mergeRunEvents(current, [event]));
    });
  }, [boardId, runId, subscribe]);

  const runEvents =
    runId === null ? [] : events.filter((event) => event.run_id === runId);
  const status = derivedRunStatus(runEvents, run?.status ?? null);
  const applied = appliedCommandId(runEvents);
  const entries = buildConsoleEntries(runEvents);
  const summary = consoleSummary(runEvents);
  // The log follows its own tail: a run that keeps reporting has to keep being
  // readable without scrolling, or the console hides the newest line. Reading back
  // through the log is the exception — once the reader has scrolled more than 40px
  // from the bottom they are reading history, and yanking them forward loses the
  // line they were on.
  const entryCount = entries.length;
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    const log = logRef.current;
    if (log === null || !following) return;
    log.scrollTop = log.scrollHeight;
  }, [entryCount, following]);
  function onLogScroll(): void {
    const log = logRef.current;
    if (log === null) return;
    const distance = log.scrollHeight - log.scrollTop - log.clientHeight;
    setFollowing(distance <= TAIL_THRESHOLD_PX);
  }
  function jumpToLatest(): void {
    setFollowing(true);
    const log = logRef.current;
    if (log !== null) log.scrollTop = log.scrollHeight;
  }
  // A live run re-renders on its own so the silence it reports keeps counting;
  // a finished one does not, because its quiet is the outcome rather than a sign.
  const logRef = useRef<HTMLOListElement | null>(null);

  const nowMs = useNow(status === "running" || status === "queued");
  const liveness = runLiveness(
    runEvents,
    status,
    nowMs,
    run?.started_at ?? null,
  );
  const steerReason = steerCapabilityReason(
    run === null ? null : { ...run, status: status ?? run.status },
  );
  const usage = usageEntries(run?.usage ?? {});

  // A terminal event is the only signal that usage and settlement changed;
  // the snapshot is refreshed once rather than polled.
  const refresh = board.refresh;
  const snapshotStatus = run?.status ?? null;
  const snapshotRunId = run?.id ?? null;
  useEffect(() => {
    if (snapshotRunId === null || status === null) return;
    if (terminalStatus(status) && snapshotStatus !== status) {
      void refresh();
    }
  }, [refresh, snapshotRunId, snapshotStatus, status]);

  async function send(kind: "steer" | "interrupt"): Promise<void> {
    if (run === null) return;
    setSending(true);
    setError(null);
    try {
      const result = await api.sendRunCommand(run.id, {
        kind,
        idempotency_key: commandKey(kind, run.id),
        payload: kind === "steer" ? { message } : {},
      });
      if ("cancelled" in result) {
        setAccepted({ kind: "interrupt" });
        void refresh();
      } else {
        setAccepted({ kind: "steer", id: result.command.id });
        setMessage("");
      }
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? `${caught.code}: ${caught.message}`
          : caught instanceof Error
            ? caught.message
            : "The command failed.",
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="run-console" aria-label="Run console">
      <header className="run-console-header">
        <h3>Run console</h3>
        {attempts.length > 1 ? (
          <label className="run-console-attempt">
            <span>Attempt</span>
            <select
              value={run?.id ?? ""}
              onChange={(event) =>
                setChosenRunId(
                  event.currentTarget.value === ""
                    ? null
                    : Number(event.currentTarget.value),
                )
              }
            >
              {attempts.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.attempt} · {candidate.status}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {run === null ? (
          <span className="run-console-meta">No run yet</span>
        ) : (
          <span className="run-console-meta">
            {run.role === "reviewer" ? "Review · " : ""}
            Attempt {run.attempt} · {status}
            {summary.toolCalls === 0
              ? ""
              : ` · ${summary.toolCalls} tool ${summary.toolCalls === 1 ? "call" : "calls"}`}
            {summary.running ? " · working" : ""}
          </span>
        )}
      </header>

      {run === null ? (
        <p className="run-console-empty">
          Start a run to see its activity here.
        </p>
      ) : (
        <>
          {liveness.stalled && liveness.silentForMs !== null ? (
            <p className="run-console-stall" role="status">
              No event for {formatSilence(liveness.silentForMs)} — this run may
              be stalled. The engine is still holding it; interrupt it or wait.
            </p>
          ) : null}
          {run.retry_of_run_id === null ? null : (
            <p className="run-console-meta">
              Retry of run #{run.retry_of_run_id}
              {run.retry_reason === null ? "" : ` · ${run.retry_reason}`}
            </p>
          )}
          {/* A run that stopped for a reason says the reason here. The retryability
              badge above names what may happen next; without this line the console shows
              a status and leaves the operator to open the inbox for the cause. */}
          {run.retry_of_run_id !== null || run.retry_reason === null ? null : (
            <p className="run-console-meta">Stopped: {run.retry_reason}</p>
          )}
          {usage.length === 0 ? null : (
            <dl className="run-console-usage" aria-label="Usage">
              {usage.map((entry) => (
                <div key={entry.label}>
                  <dt>{entry.label}</dt>
                  <dd>{entry.value}</dd>
                </div>
              ))}
            </dl>
          )}

          {entries.length === 0 ? (
            <p className="run-console-empty">
              No provider activity yet. Events appear here as the run reports
              them.
            </p>
          ) : (
            <ol
              className="run-console-timeline"
              aria-label="Run events"
              ref={logRef}
              onScroll={onLogScroll}
            >
              {entries.map((entry) =>
                entry.kind === "tool" ? (
                  <li key={entry.key} className="run-console-tool">
                    <details>
                      <summary>
                        <span className="run-console-tool-name">
                          {entry.pair.name}
                        </span>
                        <span className="run-console-at">
                          {clockTime(entry.at)}
                        </span>
                        <span
                          className={
                            entry.pair.finished === null
                              ? "run-console-tool-state running"
                              : "run-console-tool-state"
                          }
                        >
                          {entry.pair.finished === null ? "running" : "done"}
                        </span>
                      </summary>
                      {/* The arguments and the result are what a person reads when
                          a call behaved unexpectedly. They are one click away rather
                          than on every row, because a working run makes hundreds. */}
                      <dl className="run-console-tool-payload">
                        {entry.pair.detail === null ? null : (
                          <>
                            <dt>What it does</dt>
                            <dd>{entry.pair.detail}</dd>
                          </>
                        )}
                        <dt>Arguments</dt>
                        <dd>
                          {payloadText(entry.pair.started.payload) ?? "none"}
                        </dd>
                        <dt>Result</dt>
                        <dd>
                          {entry.pair.finished === null
                            ? "still running"
                            : (payloadText(entry.pair.finished.payload) ??
                              "empty")}
                        </dd>
                      </dl>
                    </details>
                  </li>
                ) : entry.kind === "text" ? (
                  <li key={entry.key} className="run-console-text">
                    <span className="run-console-at">
                      {clockTime(entry.at)}
                    </span>
                    {entry.text}
                  </li>
                ) : (
                  <li
                    key={entry.key}
                    className="run-console-event"
                    data-event-id={entry.event.id}
                  >
                    <span className="run-console-at">
                      {clockTime(entry.at)}
                    </span>
                    {eventSummary(entry.event)}
                  </li>
                ),
              )}
            </ol>
          )}

          {following || entryCount === 0 ? null : (
            <button
              type="button"
              className="run-console-jump"
              onClick={jumpToLatest}
            >
              Jump to latest
            </button>
          )}

          <div className="run-console-controls">
            <label htmlFor="run-console-steer">Steer this run</label>
            <input
              id="run-console-steer"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              disabled={steerReason !== null || sending}
              aria-describedby={
                steerReason === null ? undefined : "run-console-reason"
              }
              placeholder={
                steerReason === null
                  ? "Add guidance for the running provider."
                  : "Mid-run input unavailable"
              }
            />
            <div className="run-console-actions">
              <button
                type="button"
                className="button secondary"
                disabled={steerReason !== null || sending || message === ""}
                onClick={() => void send("steer")}
              >
                Send
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={sending || status !== "running"}
                onClick={() => void send("interrupt")}
              >
                Interrupt
              </button>
            </div>
            {steerReason === null ? null : (
              <p
                className="run-console-reason"
                id="run-console-reason"
                role="note"
              >
                {steerReason}
              </p>
            )}
            {accepted === null ? null : accepted.kind === "interrupt" ? (
              <p className="run-console-command" role="status">
                Interrupt sent · the run is stopping
              </p>
            ) : (
              <p className="run-console-command" role="status">
                Steer accepted as command #{accepted.id}
                {applied === accepted.id
                  ? " · applied"
                  : " · awaiting executor"}
              </p>
            )}
            {error === null ? null : (
              <p className="run-console-error" role="alert">
                {error}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** The wall clock, to the second: when a row happened, not how long ago. */
function clockTime(at: string): string {
  const parsed = new Date(at);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/**
 * The readable part of a tool payload. A provider's arguments arrive as a nested
 * object, and a console is a place to read them, not to inspect a tree.
 */
function payloadText(payload: Record<string, unknown>): string | null {
  const text = JSON.stringify(payload, null, 2);
  if (text === undefined) return null;
  const trimmed = text.trim();
  return trimmed === "{}" ? null : trimmed;
}
