"use client";
import type {
  NodeQuestion,
  QuestionAttachmentInput,
  WorkNode,
} from "@work-graph/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../lib/api";
import { useBoard } from "./board-context";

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

function open(question: NodeQuestion): boolean {
  return question.status === "queued" || question.status === "running";
}

/** What an answerer can be shown: the four image types the engine accepts. */
const ATTACHABLE = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;

/** A pasted or dropped file as base64, which is how the ask carries it. */
async function asBase64(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result: unknown = reader.result;
      if (typeof result === "string") resolve(result);
      else reject(new Error(`Could not read ${file.name}.`));
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
  const comma = dataUrl.indexOf(",");
  return comma === -1 ? "" : dataUrl.slice(comma + 1);
}

/**
 * Questions asked beside the card.
 *
 * A question is not a request: it is not added to the card, no run starts, and the
 * next run is not told about it. The answer is the whole output — which is why this
 * sits beside the thread rather than in it, and why the panel says so.
 */
export function NodeQuestionPanel({ node }: { node: WorkNode }) {
  const [questions, setQuestions] = useState<NodeQuestion[] | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [escalating, setEscalating] = useState<string | null>(null);
  const [attached, setAttached] = useState<
    (QuestionAttachmentInput & { size: number })[]
  >([]);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(true);
  const board = useBoard();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async (): Promise<NodeQuestion[]> => {
    try {
      const payload = await api.nodeQuestions(node.id);
      if (mounted.current) setQuestions(payload.questions);
      return payload.questions;
    } catch (error) {
      if (mounted.current) {
        setFailure(
          error instanceof Error
            ? error.message
            : "The questions could not be read.",
        );
      }
      return [];
    }
  }, [node.id]);

  useEffect(() => {
    setQuestions(null);
    setFailure(null);
    void load();
  }, [load]);

  // The answer arrives as an event on the board stream and is read from its row:
  // the event is the signal, the row is the truth, and the stream closes the gap
  // between asking and reading without a poll.
  const settled = useRef<(questionId: string) => void>(() => undefined);
  // The frame says a row moved; it does not say where to. Reading the row is the
  // only way to learn the status, so nothing here invents one.
  settled.current = () => {
    void load();
  };
  useEffect(
    () =>
      board.subscribe((event) => {
        if (event.type !== "question.settled") return;
        const payload = event.payload as { question_id?: unknown };
        if (typeof payload.question_id !== "string") return;
        if (event.node_id !== null && event.node_id !== node.id) return;
        settled.current(payload.question_id);
      }),
    [board, node.id],
  );

  async function cancel(questionId: string): Promise<void> {
    setFailure(null);
    try {
      const settledQuestion = await api.cancelQuestion(questionId);
      setQuestions((current) =>
        current === null
          ? current
          : current.map((question) =>
              question.id === questionId ? settledQuestion.question : question,
            ),
      );
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : "The question could not be stopped.",
      );
    }
  }

  /**
   * A screenshot is the usual way a person shows a defect, so a file pasted or
   * dropped into the box is attached to the question rather than described in it.
   * The text may then be empty: the picture is the question.
   */
  async function attach(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    setFailure(null);
    const accepted: (QuestionAttachmentInput & { size: number })[] = [];
    try {
      for (const file of files) {
        if (attached.length + accepted.length >= MAX_ATTACHMENTS) {
          setFailure(`At most ${MAX_ATTACHMENTS} files to a question.`);
          break;
        }
        if (!ATTACHABLE.has(file.type)) {
          setFailure(`${file.name} is not an image the engine accepts.`);
          continue;
        }
        if (file.size > MAX_ATTACHMENT_BYTES) {
          setFailure(`${file.name} is larger than 6 MB.`);
          continue;
        }
        accepted.push({
          name: file.name || "image",
          media_type: file.type as QuestionAttachmentInput["media_type"],
          data_base64: await asBase64(file),
          size: file.size,
        });
      }
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : "The file could not be read as an image.",
      );
    }
    if (accepted.length > 0)
      setAttached((current) => [...current, ...accepted]);
  }

  async function ask(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const body = draft.trim();
    if (body.length === 0 || pending) return;
    setPending(true);
    setFailure(null);
    try {
      const created = await api.askQuestion(
        node.id,
        body,
        attached.map(({ name, media_type, data_base64 }) => ({
          name,
          media_type,
          data_base64,
        })),
      );
      setDraft("");
      setAttached([]);
      setQuestions((current) => [...(current ?? []), created.question]);
    } catch (error) {
      setFailure(
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "The question could not be asked.",
      );
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  /**
   * Takes a question to a run. Some answers are not in the snapshot — a pull
   * request, a line of history, a file in another repository — and no question can
   * reach them. A run can: it reads the card's requests, so the question is written
   * there first, and then the run is started to answer it.
   */
  async function escalate(question: NodeQuestion): Promise<void> {
    if (escalating !== null) return;
    setEscalating(question.id);
    setFailure(null);
    try {
      const handed = await api.escalateQuestion(node.id, question.id);
      setQuestions((current) =>
        current === null
          ? current
          : current.map((entry) =>
              entry.id === question.id ? handed.question : entry,
            ),
      );
    } catch (error) {
      setFailure(
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "The run could not be started.",
      );
    } finally {
      if (mounted.current) setEscalating(null);
    }
  }

  const asking = questions?.find((question) => open(question)) ?? null;

  return (
    <section className="question-panel" aria-label="Ask beside the card">
      <div className="thread-heading">
        <span className="inspector-section-title">Ask</span>
        {asking === null ? null : (
          <span className="thread-waiting">
            answering…
            <button
              type="button"
              className="question-cancel"
              onClick={() => void cancel(asking.id)}
            >
              Stop
            </button>
          </span>
        )}
      </div>
      <p className="thread-hint">
        A question is answered from the card, the files its last run left, and
        anything you paste or drop into the box — no repository, no history, no
        network. When that is not enough, take it to a run.
      </p>

      <form
        className="question-composer"
        onSubmit={(event) => {
          void ask(event);
        }}
      >
        <label>
          Ask a question
          <textarea
            rows={2}
            value={draft}
            placeholder="Does the away rule need a server-side check?"
            onChange={(event) => setDraft(event.currentTarget.value)}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (files.length === 0) return;
              event.preventDefault();
              void attach(files);
            }}
            onDragOver={(event) => {
              // Only a file drag is ours; a text drag keeps the browser's behaviour.
              if (event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
              }
            }}
            onDrop={(event) => {
              const files = [...event.dataTransfer.files];
              if (files.length === 0) return;
              event.preventDefault();
              void attach(files);
            }}
          />
        </label>
        {attached.length === 0 ? null : (
          <ul className="question-attachments">
            {attached.map((attachment, index) => (
              <li key={`${attachment.name}-${index}`}>
                <span>{attachment.name}</span>
                <span className="question-usage">
                  {Math.max(1, Math.round(attachment.size / 1024))} KB
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setAttached((current) =>
                      current.filter((_, position) => position !== index),
                    )
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="submit"
          disabled={pending || asking !== null || draft.trim().length === 0}
        >
          {asking === null ? "Ask" : "Answering…"}
        </button>
      </form>

      {failure === null ? null : (
        <p className="thread-failure" role="status">
          {failure}
        </p>
      )}

      {questions === null ? null : questions.length === 0 ? null : (
        <ol className="question-list">
          {[...questions].reverse().map((question) => (
            <li key={question.id} className="question-entry">
              <div className="thread-meta">
                <span className="thread-author">You</span>
                <span className="thread-time">
                  {shortTime(question.created_at)}
                </span>
                <span
                  className={`thread-state ${open(question) ? "waiting" : ""}`}
                >
                  {question.status === "answered"
                    ? question.model === null
                      ? "answered"
                      : `answered by ${question.model}`
                    : question.status === "failed"
                      ? "not answered"
                      : question.status === "cancelled"
                        ? "stopped"
                        : "asking…"}
                </span>
              </div>
              <p className="thread-body">{question.body}</p>
              {question.answer === null ? null : (
                <p className="question-answer">{question.answer}</p>
              )}
              {question.error === null ? null : (
                <p className="thread-failure">{question.error.message}</p>
              )}
              {question.usage === null ? null : (
                <p className="question-usage">
                  {question.usage.input_tokens} in ·{" "}
                  {question.usage.output_tokens} out
                </p>
              )}
              {question.escalated_run_id == null ? null : (
                <p className="question-usage">
                  handed to run {question.escalated_run_id}: the thread and the
                  files above carry its answer
                </p>
              )}
              {open(question) || question.escalated_run_id != null ? null : (
                <button
                  type="button"
                  className="question-escalate"
                  disabled={escalating !== null}
                  onClick={() => void escalate(question)}
                  title="Record this question as a request and start a run that can read the repository"
                >
                  {escalating === question.id
                    ? "Starting…"
                    : "Answer with a run"}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
