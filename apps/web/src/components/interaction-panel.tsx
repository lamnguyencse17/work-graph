"use client";

import type { Interaction, Run, WorkNode } from "@work-graph/contracts";
import { useState } from "react";
import { ApiError, api } from "../lib/api";
import {
  answerIdempotencyKey,
  answerResponse,
  answerableDialog,
  dialogCapabilityReason,
  dialogDetails,
  isLateAnswer,
} from "../lib/dialogs";
import { useBoard } from "./board-context";

/**
 * The dialog a run is waiting on, answerable from the node it belongs to.
 *
 * A dialog whose run already ended still answers here: the engine continues the
 * run in a new attempt, and this panel says so before a human sends anything, so
 * nobody is surprised that their answer arrived after the fact.
 */
export function InteractionPanel({ node }: { node: WorkNode }) {
  const board = useBoard();
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<
    { kind: "idle" } | { kind: "sent" } | { kind: "error"; message: string }
  >({ kind: "idle" });
  const [sending, setSending] = useState(false);

  const graph = board.graph;
  if (graph === null) return null;

  const run: Run | null =
    graph.runs
      .filter((candidate) => candidate.node_id === node.id)
      .sort((left, right) => right.id - left.id)[0] ?? null;
  const interaction: Interaction | null = answerableDialog(
    graph.interactions,
    run,
  );
  if (interaction === null || run === null) return null;

  const reason = dialogCapabilityReason(run, interaction);
  const options = interaction.request.options;
  const answer = selected ?? text;
  const canSubmit = reason === null && !sending && answer.trim().length > 0;
  // An approval is a decision, so its verdict is a button rather than text: a
  // refusal is not a special kind of answer, and its note is optional.
  const canDecide = reason === null && !sending;
  const details = dialogDetails(interaction);

  const submit = async (approved?: boolean): Promise<void> => {
    if (approved === undefined ? !canSubmit : !canDecide) return;
    setSending(true);
    setStatus({ kind: "idle" });
    try {
      await api.sendRunCommand(run.id, {
        kind: "answer",
        idempotency_key: answerIdempotencyKey(interaction),
        payload: {
          interaction_id: interaction.id,
          response: answerResponse(interaction, {
            answer,
            respondedBy: "human",
            ...(approved === undefined ? {} : { approved }),
          }),
        },
      });
      setStatus({ kind: "sent" });
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof ApiError
            ? error.message
            : "The answer could not be sent.",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="interaction-panel" aria-label="Waiting dialog">
      <div className="interaction-heading">
        <span className="interaction-type">
          {interaction.type === "approval" ? "Approval" : "Question"}
        </span>
        <strong>{interaction.request.title}</strong>
      </div>
      <p className="interaction-prompt">{interaction.request.prompt}</p>

      {details.toolInput === null ? null : (
        <div className="interaction-details">
          <span className="interaction-details-label">
            {details.toolName === null
              ? "Arguments"
              : `${details.toolName} arguments`}
          </span>
          <pre className="interaction-details-body">{details.toolInput}</pre>
        </div>
      )}
      {details.truncated ? (
        <p className="interaction-details-note" role="note">
          The arguments were too large to carry; decide from the description
          above.
        </p>
      ) : null}

      {isLateAnswer(interaction) ? (
        <p className="interaction-late" role="note">
          This run already finished. Answering continues it as a new attempt,
          and your answer is recorded as late.
        </p>
      ) : null}

      {options.length === 0 ? null : (
        <fieldset className="interaction-options">
          <legend>Choose one</legend>
          {options.map((option) => (
            <label key={option}>
              <input
                type="radio"
                name="interaction-option"
                value={option}
                checked={selected === option}
                disabled={reason !== null}
                onChange={() => {
                  setSelected(option);
                  setText("");
                }}
              />
              {option}
            </label>
          ))}
        </fieldset>
      )}

      <label className="interaction-answer">
        {interaction.type === "approval" ? "Note (optional)" : "Answer"}
        <textarea
          rows={3}
          value={text}
          disabled={reason !== null}
          aria-describedby={reason === null ? undefined : "interaction-reason"}
          onChange={(event) => {
            setText(event.target.value);
            setSelected(null);
          }}
        />
      </label>

      {reason === null ? null : (
        <p className="interaction-reason" id="interaction-reason" role="note">
          {reason}
        </p>
      )}
      {status.kind === "sent" ? (
        <p className="interaction-sent" role="status">
          {isLateAnswer(interaction)
            ? "Answer sent; the run continues in a new attempt."
            : "Answer sent."}
        </p>
      ) : null}
      {status.kind === "error" ? (
        <p className="interaction-error" role="alert">
          {status.message}
        </p>
      ) : null}

      {interaction.type === "approval" ? (
        <div className="interaction-actions">
          <button
            type="button"
            className="button danger"
            disabled={!canDecide}
            onClick={() => void submit(false)}
          >
            {sending ? "Sending…" : "Refuse"}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!canDecide}
            onClick={() => void submit(true)}
          >
            Approve
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="button primary"
          disabled={!canSubmit}
          onClick={() => void submit()}
        >
          {sending ? "Sending…" : "Send answer"}
        </button>
      )}
    </section>
  );
}
