"use client";

import { useCallback, useEffect, useState } from "react";
import type { Run, WorkNode } from "@work-graph/contracts";
import { api } from "@/lib/api";

type NodeOutput = Awaited<ReturnType<typeof api.nodeOutput>>;

/**
 * What each run said, stage by stage: the verdict it ended on and the answer
 * behind it. This is the surface a reader opens instead of scrolling a console.
 *
 * The files live in their own tab — a file is read at length, and a reader who
 * opened one should not have eleven answers above it.
 *
 * Only the newest answer is open. Eleven expanded answers is a wall of prose that
 * hides the one run the reader came for.
 */
export function NodeOutputPanel({ node }: { node: WorkNode }) {
  const [output, setOutput] = useState<NodeOutput | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOutput(await api.nodeOutput(node.id));
      setError(null);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not read output.",
      );
    }
  }, [node.id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== null) {
    return (
      <p className="output-empty" role="alert">
        {error}
      </p>
    );
  }
  if (output === null) {
    return <p className="output-empty">Reading what this task produced…</p>;
  }

  const newestFirst = [...output.runs].sort(
    (left, right) => right.run.id - left.run.id,
  );
  return (
    <div className="inspector-body output-body">
      {newestFirst.length === 0 ? (
        <p className="output-empty">
          Nothing has run yet. Start a run and its answer lands here.
        </p>
      ) : (
        <section aria-label="Run answers" className="output-answers">
          {newestFirst.map(({ run, stage, answer }, index) => {
            const body =
              answer.final_text === null ? null : (
                <AnswerText text={answer.final_text} />
              );
            const reason =
              run.status === "failed" && run.retry_reason !== null ? (
                <p className="output-reason">
                  Stopped: {retryReasonOf(run.retry_reason)}
                </p>
              ) : null;
            const header = (
              <span className="output-answer-header">
                <span className="output-answer-stage">
                  {stage?.name ?? "Unstaged"}
                </span>
                <span className="output-answer-run">
                  Run #{run.id} · {run.role} · attempt {run.attempt}
                </span>
                <span
                  className={`output-verdict ${run.status}`}
                  data-verdict={run.status}
                >
                  {verdictOf(run)}
                </span>
              </span>
            );

            if (index === 0) {
              return (
                <article key={run.id} className="output-answer">
                  <header>{header}</header>
                  {body ?? (
                    <p className="output-empty">
                      This run ended without an answer.
                    </p>
                  )}
                  {reason}
                </article>
              );
            }

            return (
              <details
                key={run.id}
                className="output-answer output-answer-folded"
              >
                <summary>{header}</summary>
                {body ?? (
                  <p className="output-empty">
                    This run ended without an answer.
                  </p>
                )}
                {reason}
              </details>
            );
          })}
        </section>
      )}

      <p className="output-hint">
        {output.runs.length === 0
          ? ""
          : `Newest first · ${output.runs.length} ${
              output.runs.length === 1 ? "run" : "runs"
            }`}
      </p>
    </div>
  );
}

/** A verdict a reader can act on, not the status enum. */
function verdictOf(run: Run): string {
  switch (run.status) {
    case "completed":
      return "done";
    case "failed":
      return "stopped";
    case "cancelled":
      return "cancelled";
    default:
      return run.status;
  }
}

/**
 * Why a run stopped, in the words a person uses. The engine's reasons are
 * identifiers for the retry rules; a reader needs to know what happened.
 */
const RETRY_REASONS: Readonly<Record<string, string>> = {
  max_attempts_reached: "the retry limit was reached",
  provider_failed: "the provider stopped",
  provider_timeout: "the provider timed out",
  invalid_provider_configuration: "the provider refused the configuration",
  invalid_provider_output: "the provider's output was rejected",
  lease_expired: "the engine lost the run's lease",
  cancelled_by_user: "it was cancelled",
};

function retryReasonOf(reason: string): string {
  return RETRY_REASONS[reason] ?? reason.replace(/_/g, " ");
}

const ANSWER_LIMIT = 2_000;

/**
 * An answer read at the length it was written. The panel used to clip at 2,000
 * characters and send the reader to the console to see the rest; the rest is the
 * part worth reading when an answer overshoots, so it opens in place instead.
 */
function AnswerText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const hidden = text.length - ANSWER_LIMIT;

  if (text.length <= ANSWER_LIMIT || expanded) {
    return <pre className="output-text">{text}</pre>;
  }

  return (
    <>
      <pre className="output-text">{text.slice(0, ANSWER_LIMIT)}</pre>
      <button
        type="button"
        className="output-more"
        onClick={() => setExpanded(true)}
      >
        Show full answer ({hidden} more{" "}
        {hidden === 1 ? "character" : "characters"})
      </button>
    </>
  );
}
