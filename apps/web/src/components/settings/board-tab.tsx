"use client";

import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import { api, ApiError } from "@/lib/api";
import type { ApprovalRuleView } from "@work-graph/contracts";
import { useBoard } from "../board-context";
import { ErrorList } from "../error-list";
import { describeError, type ErrorReport } from "@/lib/errors";
import { platformLabel } from "@/lib/view-model";
import { stageUpdateInput } from "@/lib/stage-input";
import { useBodyFocus } from "../dialog-focus";

/**
 * The value every entry shares, or `""` when they disagree. A board has no
 * reviewer or attempt limit of its own, so the form shows a stage default only
 * when every stage already agrees on it.
 */
function commonValue(values: readonly string[]): string {
  if (values.length === 0) return "";
  const [first, ...rest] = values;
  return rest.every((value) => value === first) ? (first ?? "") : "";
}

/**
 * What this board has been told not to stop for.
 *
 * The list is the whole record, revoked rules included: an operator asking "what
 * has this board been allowed to do" needs the grants that were withdrawn as much
 * as the ones that stand, or a permission they revoked looks like one that never
 * existed.
 */
export function ApprovalRules({ boardId }: { readonly boardId: string }) {
  const [rules, setRules] = useState<readonly ApprovalRuleView[]>([]);
  const [live, setLive] = useState<readonly string[]>([]);
  const [pattern, setPattern] = useState("");
  const [pending, setPending] = useState(false);
  const [report, setReport] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await api.approvalRules(boardId);
      setRules(loaded.rules);
      setLive(loaded.live);
    } catch (error) {
      setReport(
        error instanceof ApiError
          ? error.message
          : "The board's standing approvals could not be read.",
      );
    }
  }, [boardId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<unknown>): Promise<void> {
    setPending(true);
    setReport(null);
    try {
      await work();
      await load();
    } catch (error) {
      // The engine's sentence is carried through: it names what a rule may be
      // ("a single command, no wildcards"), which is what the person needs.
      setReport(
        error instanceof ApiError
          ? error.message
          : error instanceof Error && error.message !== ""
            ? error.message
            : "The standing approval could not be changed.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="settings-section" aria-labelledby="board-approvals">
      <h3 className="inspector-section-title" id="board-approvals">
        Standing approvals
      </h3>
      <p className="settings-section-note">
        Commands this board does not stop for. The engine refuses a rule that
        names a wildcard, chains two commands, or does something destructive.
      </p>
      {rules.length === 0 ? (
        <p className="field-hint">
          Nothing is approved in advance. Every command a run needs is asked
          once.
        </p>
      ) : (
        <ul className="approval-rule-list">
          {rules.map((rule) => {
            const revoked = rule.revokedAt !== null;
            return (
              <li key={rule.id} className={revoked ? "revoked" : undefined}>
                <code>{rule.pattern}</code>
                <span className="approval-rule-state">
                  {revoked ? "Revoked" : "Live"}
                </span>
                {revoked ? null : (
                  <button
                    type="button"
                    className="button secondary"
                    disabled={pending}
                    onClick={() =>
                      void run(() =>
                        api.revokeApprovalRule(boardId, rule.pattern),
                      )
                    }
                  >
                    Revoke
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <label>
        Approve a command in advance
        <input
          value={pattern}
          placeholder="pnpm test"
          onChange={(event) => setPattern(event.currentTarget.value)}
        />
      </label>
      <p className="field-hint">
        One command, exactly as a run would type it. A rule covers the command
        and its arguments, and nothing after a separator.
      </p>
      <button
        type="button"
        className="button secondary"
        disabled={pending || pattern.trim().length === 0}
        onClick={() =>
          void run(async () => {
            await api.grantApprovalRule(boardId, pattern.trim());
            setPattern("");
          })
        }
      >
        {pending ? "Working…" : "Approve this command"}
      </button>
      {live.length === 0 ? null : (
        <p className="field-hint" role="status">
          {live.length === 1
            ? "1 command is approved in advance."
            : `${live.length} commands are approved in advance.`}
        </p>
      )}
      {report === null ? null : (
        <p className="field-hint handoff-error" role="alert">
          {report}
        </p>
      )}
    </section>
  );
}

export function BoardTab({ onClose }: { onClose: () => void }) {
  const board = useBoard();
  const current = board.graph?.board ?? null;
  const stages = board.graph?.stage_nodes ?? [];
  const savedReviewer = current?.default_reviewer_profile_id ?? "";
  const savedAttempts = commonValue(
    stages.map((stage) => String(stage.stage.retry_policy.max_attempts)),
  );
  const [name, setName] = useState(current?.name ?? "");
  const [goal, setGoal] = useState(current?.goal ?? "");
  const [profileId, setProfileId] = useState(
    current?.default_executor_profile_id ?? "",
  );
  const [reviewerId, setReviewerId] = useState(savedReviewer);
  const [maxAttempts, setMaxAttempts] = useState(savedAttempts);
  const [allowDecompose, setAllowDecompose] = useState(
    current?.allow_decompose ?? false,
  );
  const [pending, setPending] = useState(false);
  const [report, setReport] = useState<ErrorReport | null>(null);
  const bodyRef = useBodyFocus<HTMLFormElement>();

  if (current === null) return null;
  const attempts = maxAttempts.trim() === "" ? null : Number(maxAttempts);
  const attemptsValid =
    attempts === null || (Number.isInteger(attempts) && attempts >= 0);
  const canSubmit = name.trim().length > 0 && attemptsValid && !pending;

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setReport(null);
    try {
      await board.updateBoardSettings({
        name: name.trim(),
        goal: goal.trim(),
        default_executor_profile_id: profileId === "" ? null : profileId,
        // The board owns the reviewer; a stage that names its own keeps it.
        default_reviewer_profile_id: reviewerId === "" ? null : reviewerId,
        allow_decompose: allowDecompose,
      });
      // Only a value the person changed is written to the stages: a save that
      // leaves these alone must not flatten per-stage tuning.
      // Attempts are a per-stage retry policy, so the board-wide control is a bulk edit
      // and only runs when the person changed it.
      if (attempts !== null && maxAttempts !== savedAttempts) {
        for (const stage of stages) {
          await board.updateStage(
            stage.id,
            stageUpdateInput(stage, {
              retry_policy: {
                ...stage.stage.retry_policy,
                max_attempts: attempts,
              },
            }),
          );
        }
      }
      onClose();
    } catch (error) {
      setReport(describeError(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      ref={bodyRef}
      className="dialog-body settings-body"
      onSubmit={(event) => {
        void submit(event);
      }}
      aria-label="This board settings"
    >
      <p className="settings-intro">
        A board names a default executor and a default reviewer. The executor is
        the fallback for a stage or task that names none; the reviewer is what
        every stage inherits unless it names its own. Maximum attempts belong to
        each stage&rsquo;s retry policy, so saving one here sets them all at
        once.
      </p>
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
          rows={3}
          value={goal}
          onChange={(event) => setGoal(event.currentTarget.value)}
        />
      </label>
      <label>
        Default executor profile
        <select
          value={profileId}
          onChange={(event) => setProfileId(event.currentTarget.value)}
        >
          <option value="">No default executor</option>
          {board.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} ({platformLabel(profile.platform)})
            </option>
          ))}
        </select>
      </label>
      <p className="field-hint">
        With no default, every task needs an executor from its stage or its own
        override. A default only applies when both are empty.
      </p>
      <label>
        Default reviewer
        <select
          value={reviewerId}
          onChange={(event) => setReviewerId(event.currentTarget.value)}
        >
          <option value="">
            {savedReviewer === ""
              ? "No board-wide reviewer — stages keep their own"
              : "No stage reviewer"}
          </option>
          {board.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} ({platformLabel(profile.platform)})
            </option>
          ))}
        </select>
      </label>
      <p className="field-hint">
        Every stage that names no reviewer of its own inherits this one. A stage
        that names its own keeps it. Picking the executor&rsquo;s own profile is
        allowed, but that reviewer shares the executor&rsquo;s identity, so the
        engine refuses those reviews rather than record one that is not
        independent.
      </p>
      <label>
        Maximum attempts for every stage
        <input
          type="number"
          min={0}
          value={maxAttempts}
          placeholder={savedAttempts === "" ? "mixed" : undefined}
          onChange={(event) => setMaxAttempts(event.currentTarget.value)}
        />
      </label>
      <p className="field-hint">
        Attempts belong to each stage’s retry policy; this sets them all at
        once. Leave it blank to keep each stage’s own limit.
        {attemptsValid ? null : " Enter a whole number of attempts."}
      </p>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={allowDecompose}
          onChange={(event) => setAllowDecompose(event.currentTarget.checked)}
        />
        Cards may be split into children
      </label>
      <p className="field-hint">
        The default every stage inherits when it names none of its own, and
        every card when neither the card nor its stage says otherwise. A pickup
        run on a split card creates the children and waits for them.
      </p>
      {stages.length === 0 ? (
        <p className="field-hint">
          This board has no stages yet, so there is nothing to copy a reviewer
          or an attempt limit to.
        </p>
      ) : null}
      <ApprovalRules boardId={current.id} />
      {report === null ? null : <ErrorList report={report} />}
      <footer className="dialog-actions">
        <button type="button" className="button secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={!canSubmit}>
          {pending ? "Saving" : "Save board settings"}
        </button>
      </footer>
    </form>
  );
}
