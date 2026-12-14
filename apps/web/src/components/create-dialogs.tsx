"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type SyntheticEvent,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import type { StageNode } from "@work-graph/contracts";
import type {
  BoardTemplate,
  CreateBoardInput,
  CreateNodeInput,
} from "@/lib/types";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function DialogFrame({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Profile forms carry more fields than the board dialogs; they ask for it. */
  wide?: boolean;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const initialFocus = dialog.querySelector<HTMLElement>(
      "[data-dialog-initial-focus]",
    );
    (initialFocus ?? dialog).focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = Array.from(
        dialog?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [],
      ).filter(
        (element) =>
          !element.hasAttribute("hidden") &&
          element.getAttribute("aria-hidden") !== "true",
      );
      const first = focusable[0];
      const last = focusable.at(-1);
      if (first === undefined || last === undefined) {
        event.preventDefault();
        dialog?.focus();
        return;
      }

      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog?.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog?.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        // Only a press on the backdrop closes: the dialog stops being the target
        // the moment the press lands inside it.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className={wide ? "dialog dialog-wide" : "dialog"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button
            className="icon-button"
            type="button"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

/**
 * The templates a board can start from. The list is data, so the dialog cannot
 * offer a template the engine does not have: `boardTemplateSchema` is the one
 * enum both sides read, and every entry here is one of its members.
 */
const BOARD_TEMPLATE_CHOICES: ReadonlyArray<{
  readonly template: BoardTemplate;
  readonly label: string;
  readonly summary: string;
}> = [
  {
    template: "default",
    label: "Template",
    summary:
      "Six stages ready to run: Triage, Ready, Running, Review, Done, Archived.",
  },
  {
    template: "scratch",
    label: "Scratch",
    summary:
      "Build the workflow yourself, starting from the definition of done.",
  },
  {
    template: "software",
    label: "Software engineering",
    summary:
      "Intake, Ready to implement, Implementing, Code review, Merged, Archived. Review asks for a diff and the tests that ran.",
  },
  {
    template: "research",
    label: "Research and synthesis",
    summary:
      "Question, Sources ready, Synthesizing, Peer review, Published, Archived. Review asks for sources and traceable claims.",
  },
  {
    template: "writing",
    label: "Content and writing",
    summary:
      "Brief, Draft ready, Drafting, Editorial review, Published, Archived. Review asks for the draft and a style check.",
  },
  {
    template: "ops",
    label: "Operations and triage",
    summary:
      "Intake, Runbook ready, Executing, Verification, Resolved, Archived. Verification asks for a change log and evidence.",
  },
];

export function CreateBoardDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: CreateBoardInput) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [template, setTemplate] = useState<BoardTemplate>("default");
  const [pending, setPending] = useState(false);

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    try {
      await onCreate({ name: name.trim(), goal: goal.trim(), template });
      onClose();
    } catch {
      // The shared error banner carries the actionable message.
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogFrame title="Create board" onClose={onClose}>
      <form
        className="dialog-body"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label>
          Name
          <input
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            required
            data-dialog-initial-focus
          />
        </label>
        <label>
          Goal
          <textarea
            value={goal}
            onChange={(event) => setGoal(event.currentTarget.value)}
            rows={4}
            required
          />
        </label>
        <fieldset className="template-choice">
          <legend>Start from</legend>
          {BOARD_TEMPLATE_CHOICES.map((choice) => (
            <div className="template-option" key={choice.template}>
              <input
                id={`board-template-${choice.template}`}
                type="radio"
                name="board-template"
                value={choice.template}
                checked={template === choice.template}
                onChange={() => setTemplate(choice.template)}
              />
              <label htmlFor={`board-template-${choice.template}`}>
                <strong>{choice.label}</strong>
                <span>{choice.summary}</span>
              </label>
            </div>
          ))}
        </fieldset>
        {template === "scratch" ? (
          <div className="template-preview" aria-label="What scratch creates">
            <span className="template-preview-label">Scratch creates</span>
            <span className="template-preview-stage">
              <strong>Done</strong>
              <span>
                the definition of done: work only leaves the board from here,
                and every stage you add may move work into it
              </span>
            </span>
            <p>
              Add the stages before it as you need them; this board starts with
              the finish line.
            </p>
          </div>
        ) : null}
        <footer className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={
              pending || name.trim().length === 0 || goal.trim().length === 0
            }
          >
            {pending ? "Creating" : "Create board"}
          </button>
        </footer>
      </form>
    </DialogFrame>
  );
}

export interface InsertNodeInput {
  title: string;
  body: string;
}

export function InsertNodeDialog({
  sourceTitle,
  targetTitle,
  onClose,
  onInsert,
}: {
  sourceTitle: string;
  targetTitle: string;
  onClose: () => void;
  onInsert: (input: InsertNodeInput) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSubmit = title.trim().length > 0;

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    try {
      await onInsert({ title: title.trim(), body: body.trim() });
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The node could not be inserted.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogFrame title="Insert node" onClose={onClose}>
      <form
        className="dialog-body"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p>
          Insert between <strong>{sourceTitle}</strong> and{" "}
          <strong>{targetTitle}</strong>. The new work node stays between
          stages.
        </p>
        <label>
          Title
          <input
            value={title}
            onChange={(event) => setTitle(event.currentTarget.value)}
            required
            data-dialog-initial-focus
          />
        </label>
        <label>
          Goal
          <textarea
            value={body}
            onChange={(event) => setBody(event.currentTarget.value)}
            rows={5}
          />
        </label>
        <footer className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={pending || !canSubmit}
          >
            {pending ? "Inserting" : "Insert node"}
          </button>
        </footer>
        {error === null ? null : <p role="alert">{error}</p>}
      </form>
    </DialogFrame>
  );
}

/**
 * A task is work in a stage. The dialog names the stage instead of asking for
 * a node type: stages are the other kind of node and they are added from the
 * board, not from here.
 */
export function AddTaskDialog({
  boardId,
  stages,
  initialStageId,
  onClose,
  onCreate,
}: {
  boardId: string;
  stages: readonly StageNode[];
  initialStageId?: string;
  onClose: () => void;
  onCreate: (input: CreateNodeInput) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [stageId, setStageId] = useState(initialStageId ?? stages[0]?.id ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stage = stages.find((candidate) => candidate.id === stageId) ?? null;
  const canSubmit = title.trim().length > 0 && stage !== null;

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || stage === null) return;
    setPending(true);
    setError(null);
    try {
      await onCreate({
        board_id: boardId,
        kind: "work",
        stage_node_id: stage.id,
        workflow_state: stage.workflow_state,
        title: title.trim(),
        body: body.trim(),
      });
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The task could not be added.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogFrame title="Add task" onClose={onClose}>
      <form
        className="dialog-body"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label>
          Title
          <input
            value={title}
            onChange={(event) => setTitle(event.currentTarget.value)}
            required
            data-dialog-initial-focus
          />
        </label>
        {stages.length > 1 ? (
          <label>
            Stage
            <select
              value={stageId}
              onChange={(event) => setStageId(event.currentTarget.value)}
            >
              {stages.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.title}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="dialog-target">
            Stage: <strong>{stage?.title ?? "none"}</strong>
          </p>
        )}
        <label>
          Details (optional)
          <textarea
            value={body}
            onChange={(event) => setBody(event.currentTarget.value)}
            rows={4}
          />
        </label>
        <footer className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={pending || !canSubmit}
          >
            {pending ? "Adding" : "Add task"}
          </button>
        </footer>
        {error === null ? null : <p role="alert">{error}</p>}
      </form>
    </DialogFrame>
  );
}

/**
 * Deleting a task that has runs would discard the audit trail, so that action
 * archives instead. The dialog states which one is about to happen before the
 * user commits, and Cancel is the initially focused control.
 */
export function DeleteTaskDialog({
  title,
  hasRuns,
  onClose,
  onConfirm,
  onPurge,
}: {
  title: string;
  hasRuns: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  /**
   * Removes the card for good, for work that should never have existed. The
   * archived lane is where finished work rests, so a mistaken card does not go
   * there; the run record stays behind either way.
   */
  onPurge: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);

  async function confirm(action: () => Promise<void>) {
    setPending(true);
    try {
      await action();
      onClose();
    } catch {
      // The shared error banner carries the actionable message.
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogFrame title="Delete task" onClose={onClose}>
      <div className="dialog-body">
        <p>
          <strong>{title}</strong>{" "}
          {hasRuns
            ? "has run history. Runs are the audit trail, so this task is archived instead of deleted: the card leaves the board and the history stays."
            : "will be deleted from the board. This cannot be undone."}
        </p>
        <p className="dialog-note">
          <strong>Delete permanently</strong> is for a card that should never
          have existed — a duplicate or a probe — not for work that was
          finished. The card leaves every view and cannot come back; its runs
          stay in the record.
        </p>
        <footer className="dialog-actions">
          <button
            type="button"
            className="button secondary"
            onClick={onClose}
            data-dialog-initial-focus
          >
            Cancel
          </button>
          <button
            type="button"
            className="button danger"
            disabled={pending}
            onClick={() => void confirm(onPurge)}
          >
            {pending ? "Working…" : "Delete permanently"}
          </button>
          <button
            type="button"
            className={hasRuns ? "button primary" : "button danger"}
            disabled={pending}
            onClick={() => void confirm(onConfirm)}
          >
            {pending ? "Working…" : hasRuns ? "Archive task" : "Delete task"}
          </button>
        </footer>
      </div>
    </DialogFrame>
  );
}
