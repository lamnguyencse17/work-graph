"use client";

import { useState } from "react";
import type { Run, WorkNode } from "@work-graph/contracts";
import { ExternalLink } from "lucide-react";
import { api } from "@/lib/api";
import { describeError, type ErrorReport } from "@/lib/errors";
import { humanActionLabel, humanActionNote } from "@/lib/human-action";

/**
 * The step a run handed back to a person.
 *
 * Not every wall is a login: a one-time code, a CAPTCHA, a consent, a payment, a
 * file picker. The run cannot take any of them — and must not try, since typing a
 * password or solving a challenge on someone's behalf is the thing the brief
 * forbids. So the card says what the step is, opens the page in the browser the
 * agent itself drives when there is one (the state it leaves is what the next run
 * reads), and leaves the Run button below to continue.
 */
export function HumanActionNotice({
  node,
  run,
}: {
  node: WorkNode;
  run: Run | null;
}) {
  const note = humanActionNote(node, run);
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [resumed, setResumed] = useState(false);
  const [report, setReport] = useState<ErrorReport | null>(null);
  if (note === null) return null;

  /**
   * The step is done, so the work continues.
   *
   * The note is a comment the next run's brief already reads, written before the
   * run is started: a run that began first would compile a brief that never
   * mentions the step the person just took, and the model would be asked to work
   * out for itself whether the wall is still there.
   */
  async function resume(): Promise<void> {
    if (note === null) return;
    setResuming(true);
    setReport(null);
    try {
      await api.postComment(
        node.id,
        `The person completed the external step: ${humanActionLabel(note.kind).toLowerCase()}. Resuming from there.`,
      );
      await api.startRun(node.id);
      setResumed(true);
    } catch (error) {
      setReport(describeError(error));
    } finally {
      setResuming(false);
    }
  }

  async function openPage(): Promise<void> {
    if (note === null || note.url === null) return;
    setOpening(true);
    setReport(null);
    try {
      await api.openBrowser(note.url);
      setOpened(true);
    } catch (error) {
      setReport(describeError(error));
    } finally {
      setOpening(false);
    }
  }

  return (
    <section className="handoff-notice" aria-label="A person is needed">
      <p className="handoff-headline">
        {humanActionLabel(note.kind)}
        {note.host === null ? null : ` · ${note.host}`}
      </p>
      <p className="field-hint">
        {note.instruction.length === 0
          ? `Run #${note.run_id} stopped at a step only a person can take.`
          : `Run #${note.run_id} stopped: ${note.instruction}`}{" "}
        Take the step, then press Run
        {note.url === null
          ? "."
          : ": the browser keeps what you did, so the next run finds it done."}{" "}
        Nothing you type is stored by the engine.
      </p>
      {note.url === null ? null : (
        <>
          <p className="handoff-url" title={note.url}>
            {note.url}
          </p>
          <button
            type="button"
            className="button secondary"
            onClick={() => void openPage()}
            disabled={opening}
            aria-busy={opening || undefined}
          >
            <ExternalLink size={14} aria-hidden="true" />
            {opening
              ? "Opening…"
              : opened
                ? "Open the page again"
                : "Open the page"}
          </button>
          {opened ? (
            <p className="field-hint" role="status">
              The page opened in the browser the agent uses. Take the step
              there, then press Run.
            </p>
          ) : null}
        </>
      )}
      {report === null ? null : (
        <p className="field-hint handoff-error" role="alert">
          {report.message}
        </p>
      )}
      {/* The step is the only thing between the run and the work it was doing,
          so continuing is one press: the alternative is a person working out
          that they must post a note and then find the Run button. */}
      <button
        type="button"
        className="button"
        onClick={() => void resume()}
        disabled={resuming || resumed}
        aria-busy={resuming || undefined}
      >
        {resuming ? "Resuming…" : resumed ? "Resumed" : "Done, resume task"}
      </button>
      {resumed ? (
        <p className="field-hint" role="status">
          Resumed. The next run reads the note that the step is done.
        </p>
      ) : null}
    </section>
  );
}
