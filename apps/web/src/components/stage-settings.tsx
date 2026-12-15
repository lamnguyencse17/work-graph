"use client";
import "@/app/settings.css";

import {
  useEffect,
  useId,
  useMemo,
  useState,
  type SyntheticEvent,
} from "react";
import type { StageNode } from "@work-graph/contracts";
import { api, type SkillSummary } from "@/lib/api";
import { useBoard } from "./board-context";
import { DialogFrame } from "./create-dialogs";
import type { CreateStageInput, UpdateStageInput } from "@/lib/types";
import { stageUpdateInput } from "@/lib/stage-input";
import { boardDefaultsOf } from "@/lib/board-defaults";

function lines(value: readonly string[]): string {
  return value.join("\n");
}

function parseLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseStates(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** A nullable grant as the form's three-way choice; null is "ask the profile". */
type AccessChoice = "inherit" | "allow" | "deny";

function accessChoice(value: boolean | null | undefined): AccessChoice {
  return value === null || value === undefined
    ? "inherit"
    : value
      ? "allow"
      : "deny";
}

function accessValue(choice: AccessChoice): boolean | null {
  return choice === "inherit" ? null : choice === "allow";
}

/** One row per skill name, with every adapter that carries it. */
interface SkillRow {
  name: string;
  description: string;
  sources: string[];
}

function skillRows(catalog: readonly SkillSummary[]): SkillRow[] {
  const byName = new Map<string, SkillRow>();
  for (const skill of catalog) {
    const row = byName.get(skill.name) ?? {
      name: skill.name,
      description: "",
      sources: [],
    };
    if (!row.sources.includes(skill.source)) row.sources.push(skill.source);
    if (row.description === "") row.description = skill.description;
    byName.set(skill.name, row);
  }
  return [...byName.values()].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
}

function retryPolicy(maxAttempts: number): StageNode["stage"]["retry_policy"] {
  return {
    max_attempts: maxAttempts,
    auto_retry: false,
    prefer_checkpoint_resume: false,
    requires_human_approval: false,
    allowed_platforms: [],
    allowed_models: [],
    non_retriable_reasons: [],
  };
}

/**
 * A stage needs a workflow state, but naming the stage is the decision the
 * person is making. Deriving the state from the name keeps the form to what the
 * contract asks for — a name and an optional guide — while the field stays
 * editable for a workflow that already has a vocabulary.
 */
function stateFromTitle(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.length === 0 ? "stage" : slug;
}

function ProfileSelects({
  executorId,
  reviewerId,
  onExecutorChange,
  onReviewerChange,
}: {
  executorId: string | null;
  reviewerId: string | null;
  onExecutorChange: (id: string | null) => void;
  onReviewerChange: (id: string | null) => void;
}) {
  const board = useBoard();
  // An empty choice is not "nothing": the engine falls back to the board's own
  // default, so the option names the profile that fallback lands on.
  const defaults = boardDefaultsOf(board.graph);
  const inheritedExecutor = board.profiles.find(
    (profile) => profile.id === defaults?.executorProfileId,
  );
  const inheritedReviewer = board.profiles.find(
    (profile) => profile.id === defaults?.reviewerProfileId,
  );
  const inheritLabel = (profile: { name: string } | undefined) =>
    profile === undefined
      ? "None — the board has no default"
      : `Inherit from board — ${profile.name}`;
  return (
    <>
      <label>
        Default executor
        <select
          value={executorId ?? ""}
          onChange={(event) =>
            onExecutorChange(event.currentTarget.value || null)
          }
        >
          <option value="">{inheritLabel(inheritedExecutor)}</option>
          {board.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} ({profile.platform})
            </option>
          ))}
        </select>
      </label>
      <label>
        Default reviewer
        <select
          value={reviewerId ?? ""}
          onChange={(event) =>
            onReviewerChange(event.currentTarget.value || null)
          }
        >
          <option value="">{inheritLabel(inheritedReviewer)}</option>
          {board.profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} ({profile.platform})
              {profile.id === executorId
                ? " — same profile as the executor"
                : ""}
            </option>
          ))}
        </select>
      </label>
      {/*
        Every profile is offered: with one profile, hiding it left only
        "Unassigned" and no way to express intent. The trade-off is stated
        where the choice is made instead of being made for the person.
      */}
      {reviewerId !== null && reviewerId === executorId ? (
        <p className="field-hint" role="note">
          This reviewer is the executor’s own profile. A review from the same
          model is not independent, and the run is recorded that way.
        </p>
      ) : null}
    </>
  );
}

export function StageSettingsForm({
  stage,
  onSaved,
  onCancel,
  onDeleted,
}: {
  stage: StageNode;
  onSaved: () => void;
  onCancel?: () => void;
  onDeleted?: () => void;
}) {
  const board = useBoard();
  const dangerId = useId();
  const [name, setName] = useState(stage.title);
  const [description, setDescription] = useState(stage.body);
  const [guide, setGuide] = useState(stage.stage.guide_markdown);
  const [workflowState, setWorkflowState] = useState(stage.workflow_state);
  const [order, setOrder] = useState(String(stage.order));
  const [allowedFrom, setAllowedFrom] = useState(
    stage.stage.policy.allowed_from.join(", "),
  );
  const [allowedTo, setAllowedTo] = useState(
    stage.stage.policy.allowed_to.join(", "),
  );
  const [entryCriteria, setEntryCriteria] = useState(
    lines(stage.stage.policy.entry_criteria),
  );
  const [exitCriteria, setExitCriteria] = useState(
    lines(stage.stage.policy.exit_criteria),
  );
  const [requiredArtifacts, setRequiredArtifacts] = useState(
    lines(stage.stage.policy.required_artifacts),
  );
  const [requiredChecks, setRequiredChecks] = useState(
    lines(stage.stage.policy.required_checks),
  );
  const [approvalPolicy, setApprovalPolicy] = useState(
    stage.stage.policy.approval_policy,
  );
  const [advanceOnComplete, setAdvanceOnComplete] = useState(
    stage.stage.policy.advance_on_complete ?? "",
  );
  // Null is the stage's own way of saying "ask the board", the same word the card
  // uses for "ask the stage", so the three levels resolve the same way.
  const boardDefault = board.graph?.board?.allow_decompose ?? false;
  const [allowDecompose, setAllowDecompose] = useState<
    "inherit" | "allow" | "refuse"
  >(
    stage.stage.policy.allow_decompose === null ||
      stage.stage.policy.allow_decompose === undefined
      ? "inherit"
      : stage.stage.policy.allow_decompose
        ? "allow"
        : "refuse",
  );
  const [wipLimit, setWipLimit] = useState(
    stage.stage.policy.wip_limit === null
      ? ""
      : String(stage.stage.policy.wip_limit),
  );
  // Browser and skill access follow the same three-way shape as decomposition:
  // inherit asks the executor profile, and the lane decides otherwise.
  const [allowBrowser, setAllowBrowser] = useState<AccessChoice>(
    accessChoice(stage.stage.policy.allow_browser),
  );
  const [allowSkills, setAllowSkills] = useState<AccessChoice>(
    accessChoice(stage.stage.policy.allow_skills),
  );
  const [selectedSkills, setSelectedSkills] = useState<string[]>([
    ...(stage.stage.policy.allowed_skills ?? []),
  ]);
  const [catalog, setCatalog] = useState<SkillSummary[]>([]);
  const [skillFilter, setSkillFilter] = useState("");
  useEffect(() => {
    let active = true;
    // A failed crawl is not a failed form: the lane keeps its selection and the
    // panel says the machine returned nothing.
    Promise.resolve()
      .then(() => api.listSkills())
      .then((result) => {
        if (active) setCatalog(result.skills);
      })
      .catch(() => {
        if (active) setCatalog([]);
      });
    return () => {
      active = false;
    };
  }, []);
  const rows = useMemo(() => skillRows(catalog), [catalog]);
  const filter = skillFilter.trim().toLowerCase();
  const visibleSkills =
    filter === ""
      ? rows
      : rows.filter(
          (row) =>
            row.name.toLowerCase().includes(filter) ||
            row.description.toLowerCase().includes(filter),
        );
  const toggleSkill = (name: string, selected: boolean) => {
    setSelectedSkills((current) =>
      selected
        ? [...new Set([...current, name])]
        : current.filter((entry) => entry !== name),
    );
  };
  const [executorId, setExecutorId] = useState(
    stage.stage.default_executor_profile_id,
  );
  const [reviewerId, setReviewerId] = useState(
    stage.stage.default_reviewer_profile_id,
  );
  const [maxAttempts, setMaxAttempts] = useState(
    String(stage.stage.retry_policy.max_attempts),
  );
  const [pending, setPending] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // The live count, read from the graph the board is drawing: the refusal and
  // the server's own STAGE_NOT_EMPTY agree because both count work nodes.
  const taskCount = (board.graph?.work_nodes ?? []).filter(
    (node) => node.stage_node_id === stage.id,
  ).length;
  // Where this stage may send a finished card: the states its policy already
  // allows, named by the column that holds them where one exists.
  const allowedTargets = parseStates(allowedTo);
  const stageNames = new Map(
    (board.graph?.stage_nodes ?? []).map((candidate) => [
      candidate.workflow_state,
      candidate.title,
    ]),
  );
  const advanceTargets = allowedTargets;
  const stateName = (state: string) => stageNames.get(state) ?? state;
  const parsedOrder = Number(order);
  const parsedWip = wipLimit.trim() === "" ? null : Number(wipLimit);
  const parsedAttempts = Number(maxAttempts);
  const canSubmit =
    name.trim().length > 0 &&
    guide.trim().length > 0 &&
    workflowState.trim().length > 0 &&
    Number.isInteger(parsedOrder) &&
    parsedOrder >= 0 &&
    (parsedWip === null || (Number.isInteger(parsedWip) && parsedWip >= 1)) &&
    Number.isInteger(parsedAttempts) &&
    parsedAttempts >= 0;

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    const input: UpdateStageInput = stageUpdateInput(stage, {
      title: name.trim(),
      description: description.trim(),
      guide_markdown: guide.trim(),
      workflow_state: workflowState.trim(),
      order: parsedOrder,
      policy: {
        ...stage.stage.policy,
        allowed_from: parseStates(allowedFrom),
        allowed_to: parseStates(allowedTo),
        entry_criteria: parseLines(entryCriteria),
        exit_criteria: parseLines(exitCriteria),
        required_artifacts: parseLines(requiredArtifacts),
        required_checks: parseLines(requiredChecks),
        approval_policy: approvalPolicy,
        // The contract allows a condition only on `conditional`; keeping a stale
        // one would be refused by the engine, so changing away clears it.
        approval_condition:
          approvalPolicy === "conditional"
            ? stage.stage.policy.approval_condition
            : null,
        wip_limit: parsedWip,
        // Only a target the lane already allows is offered, so the contract's
        // own rule is satisfied by construction rather than by a refusal.
        advance_on_complete:
          advanceOnComplete === "" ? null : advanceOnComplete,
        allow_decompose:
          allowDecompose === "inherit" ? null : allowDecompose === "allow",
        allow_browser: accessValue(allowBrowser),
        allow_skills: accessValue(allowSkills),
        // A lane that withholds skills cannot name any: the contract refuses the
        // pair, so the selection is cleared rather than saved beside a refusal.
        allowed_skills: allowSkills === "deny" ? [] : selectedSkills,
      },
      default_executor_profile_id: executorId,
      default_reviewer_profile_id: reviewerId,
      retry_policy: {
        ...stage.stage.retry_policy,
        max_attempts: parsedAttempts,
      },
    });
    try {
      await board.updateStage(stage.id, input);
      onSaved();
    } catch {
      // The shared error banner carries the actionable message.
    } finally {
      setPending(false);
    }
  }

  async function removeStage() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await board.deleteStage(stage.id);
      onDeleted?.();
    } catch (failure) {
      setDeleteError(
        failure instanceof Error
          ? failure.message
          : "The stage could not be deleted.",
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <form
      className="inspector-body"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <section className="settings-section" aria-labelledby="stage-lane">
        <h3 className="inspector-section-title" id="stage-lane">
          The lane
        </h3>
        <p className="settings-section-note">
          What the lane is called, and what its cards are told before they
          start.
        </p>
        <label>
          Title
          <input
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            required
            data-dialog-initial-focus
          />
        </label>
        <label>
          Workflow state
          <input
            value={workflowState}
            onChange={(event) => setWorkflowState(event.currentTarget.value)}
            required
          />
        </label>
        <label>
          Order
          <input
            type="number"
            min={0}
            value={order}
            onChange={(event) => setOrder(event.currentTarget.value)}
            required
          />
        </label>
        <label>
          Description
          <textarea
            value={description}
            onChange={(event) => setDescription(event.currentTarget.value)}
            rows={3}
          />
        </label>
        <label>
          Guide
          <textarea
            value={guide}
            onChange={(event) => setGuide(event.currentTarget.value)}
            rows={3}
            required
          />
        </label>
      </section>
      <section className="settings-section" aria-labelledby="stage-flow">
        <h3 className="inspector-section-title" id="stage-flow">
          Flow
        </h3>
        <p className="settings-section-note">
          Which states may enter this lane, and what a card must satisfy to
          leave it.
        </p>
        <label>
          Allowed from (comma separated)
          <input
            value={allowedFrom}
            onChange={(event) => setAllowedFrom(event.currentTarget.value)}
          />
        </label>
        <label>
          Allowed to (comma separated)
          <input
            value={allowedTo}
            onChange={(event) => setAllowedTo(event.currentTarget.value)}
          />
        </label>
        <label>
          Entry criteria (one per line)
          <textarea
            value={entryCriteria}
            onChange={(event) => setEntryCriteria(event.currentTarget.value)}
            rows={3}
          />
        </label>
        <label>
          Exit criteria (one per line)
          <textarea
            value={exitCriteria}
            onChange={(event) => setExitCriteria(event.currentTarget.value)}
            rows={3}
          />
        </label>
      </section>
      <section className="settings-section" aria-labelledby="stage-gate">
        <h3 className="inspector-section-title" id="stage-gate">
          The gate
        </h3>
        <p className="settings-section-note">
          What a run must produce, and who has to accept it, before this lane
          takes it.
        </p>
        <label>
          Required artifacts (one per line)
          <textarea
            value={requiredArtifacts}
            onChange={(event) =>
              setRequiredArtifacts(event.currentTarget.value)
            }
            rows={2}
          />
        </label>
        <label>
          Required checks (one per line)
          <textarea
            value={requiredChecks}
            onChange={(event) => setRequiredChecks(event.currentTarget.value)}
            rows={2}
          />
        </label>
        <label>
          Approval
          <select
            value={approvalPolicy}
            onChange={(event) =>
              setApprovalPolicy(
                event.currentTarget
                  .value as typeof stage.stage.policy.approval_policy,
              )
            }
          >
            <option value="none">None — a run settles on its own</option>
            <option value="human_required">A person approves</option>
            <option value="reviewer_required">
              A separate reviewer approves
            </option>
            {stage.stage.policy.approval_condition === null ? null : (
              <option value="conditional">
                Approved when a condition holds
              </option>
            )}
          </select>
        </label>
        <p className="field-hint">
          {stage.stage.policy.approval_condition === null
            ? "Artifacts and checks a run must produce before this stage accepts it; leaving them empty asks for nothing."
            : `Conditional on ${stage.stage.policy.approval_condition.fact} ${stage.stage.policy.approval_condition.operator} ${JSON.stringify(stage.stage.policy.approval_condition.value)}. Changing the policy away from conditional removes it.`}
        </p>
      </section>
      <section className="settings-section" aria-labelledby="stage-behaviour">
        <h3 className="inspector-section-title" id="stage-behaviour">
          Behaviour
        </h3>
        <p className="settings-section-note">
          What happens to a card that finishes here, and what its run may reach
          for.
        </p>
        <label>
          When a run completes, move to
          <select
            value={advanceOnComplete}
            onChange={(event) =>
              setAdvanceOnComplete(event.currentTarget.value)
            }
          >
            <option value="">Stay in this stage</option>
            {advanceTargets.map((state) => (
              <option key={state} value={state}>
                {stateName(state)}
              </option>
            ))}
          </select>
        </label>
        <p className="field-hint">
          A lane that exists to do one thing says where its finished cards go.
          Only states this stage is allowed to move to are offered.
        </p>
        <label>
          WIP limit
          <input
            type="number"
            min={1}
            value={wipLimit}
            onChange={(event) => setWipLimit(event.currentTarget.value)}
          />
        </label>
        <label>
          Decomposition
          <select
            value={allowDecompose}
            onChange={(event) =>
              setAllowDecompose(
                event.currentTarget.value as "inherit" | "allow" | "refuse",
              )
            }
          >
            <option value="inherit">
              Inherit from the board ({boardDefault ? "allowed" : "forbidden"})
            </option>
            <option value="allow">
              Allowed — a pickup may split its cards
            </option>
            <option value="refuse">Forbidden — cards stay whole</option>
          </select>
        </label>
        <p className="field-hint">
          A card on this lane may be split into children by its pickup run. A
          card&apos;s own answer wins over the lane&apos;s, and the lane wins
          over the board&apos;s.
        </p>
        <label>
          Browser access
          <select
            value={allowBrowser}
            onChange={(event) =>
              setAllowBrowser(event.currentTarget.value as AccessChoice)
            }
          >
            <option value="inherit">Inherit from the executor profile</option>
            <option value="allow">Allowed — runs may browse</option>
            <option value="deny">Forbidden — no browser</option>
          </select>
        </label>
        <p className="field-hint">
          A lane that researches grants the browser itself; a lane that reads
          and writes code can refuse one a profile would otherwise offer. A tool
          the profile denies stays denied.
        </p>
        <label>
          Skill access
          <select
            value={allowSkills}
            onChange={(event) =>
              setAllowSkills(event.currentTarget.value as AccessChoice)
            }
          >
            <option value="inherit">Inherit from the executor profile</option>
            <option value="allow">Allowed — runs may use skills</option>
            <option value="deny">Forbidden — no skills</option>
          </select>
        </label>
        {allowSkills === "deny" ? (
          <p className="field-hint">
            This lane refuses skills, so it names none.
          </p>
        ) : (
          <fieldset className="stage-skills">
            <legend>Skills this lane offers</legend>
            <p className="field-hint">
              Crawled from this machine&apos;s skill folders. Leave every box
              clear to offer all of them; ticking a skill narrows the lane to
              those.
            </p>
            <input
              aria-label="Filter skills"
              placeholder="Filter by name or description"
              value={skillFilter}
              onChange={(event) => setSkillFilter(event.currentTarget.value)}
            />
            {visibleSkills.length === 0 ? (
              <p className="field-hint">
                {rows.length === 0
                  ? "No skills were found on this machine."
                  : "No skill matches that filter."}
              </p>
            ) : (
              <ul className="stage-skill-list">
                {visibleSkills.map((row) => (
                  <li key={row.name}>
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={selectedSkills.includes(row.name)}
                        onChange={(event) =>
                          toggleSkill(row.name, event.currentTarget.checked)
                        }
                      />
                      <span className="stage-skill-name">{row.name}</span>
                      <span className="stage-skill-source">
                        {row.sources.join(" · ")}
                      </span>
                    </label>
                    {row.description === "" ? null : (
                      <p className="stage-skill-description">
                        {row.description}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        )}
        <ProfileSelects
          executorId={executorId}
          reviewerId={reviewerId}
          onExecutorChange={setExecutorId}
          onReviewerChange={setReviewerId}
        />
        <label>
          Maximum attempts
          <input
            type="number"
            min={0}
            value={maxAttempts}
            onChange={(event) => setMaxAttempts(event.currentTarget.value)}
            required
          />
        </label>
      </section>
      <footer className="dialog-actions">
        {onCancel ? (
          <button type="button" className="button secondary" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
        <button
          type="submit"
          className="button primary"
          disabled={pending || !canSubmit}
        >
          {pending ? "Saving" : "Save stage"}
        </button>
      </footer>
      <section className="stage-danger" aria-labelledby={dangerId}>
        <h3 className="inspector-section-title" id={dangerId}>
          Delete stage
        </h3>
        <p className="stage-danger-count">
          {taskCount === 0
            ? "This stage holds no tasks."
            : taskCount === 1
              ? "This stage holds 1 task."
              : `This stage holds ${taskCount} tasks.`}
        </p>
        {confirmingDelete ? (
          taskCount > 0 ? (
            <div className="stage-danger-refusal" role="alert">
              <p>
                A stage with tasks is not deleted. Move or delete the{" "}
                {taskCount === 1 ? "task" : `${taskCount} tasks`} in “
                {stage.title}” first.
              </p>
              <button
                type="button"
                className="button secondary"
                onClick={() => setConfirmingDelete(false)}
              >
                Close
              </button>
            </div>
          ) : (
            <div
              className="stage-danger-confirm"
              role="group"
              aria-label={`Confirm deleting ${stage.title}`}
            >
              <p>
                Deleting “{stage.title}” removes the stage and its guide from
                the board. Nothing else is lost, and this cannot be undone.
              </p>
              <div className="dialog-actions">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setConfirmingDelete(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button danger"
                  disabled={deleting}
                  onClick={() => void removeStage()}
                >
                  {deleting ? "Deleting" : "Delete stage"}
                </button>
              </div>
            </div>
          )
        ) : (
          <button
            type="button"
            className="button danger"
            onClick={() => setConfirmingDelete(true)}
          >
            Delete stage
          </button>
        )}
        {deleteError === null ? null : <p role="alert">{deleteError}</p>}
      </section>
    </form>
  );
}

export function StageSettingsDialog({
  stage,
  onClose,
}: {
  stage: StageNode;
  onClose: () => void;
}) {
  return (
    <DialogFrame title={`Stage settings: ${stage.title}`} onClose={onClose}>
      <StageSettingsForm
        stage={stage}
        onSaved={onClose}
        onCancel={onClose}
        onDeleted={onClose}
      />
    </DialogFrame>
  );
}

export function CreateStageDialog({
  boardId,
  onClose,
  onCreate,
}: {
  boardId: string;
  onClose: () => void;
  onCreate: (input: CreateStageInput) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [workflowState, setWorkflowState] = useState("");
  const [description, setDescription] = useState("");
  const [guide, setGuide] = useState("");
  const [executorId, setExecutorId] = useState<string | null>(null);
  const [reviewerId, setReviewerId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const canSubmit = title.trim().length > 0;

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    const workflowStateValue = workflowState.trim() || stateFromTitle(title);
    const guideValue = guide.trim() || `What belongs in ${title.trim()}.`;
    const input: CreateStageInput = {
      board_id: boardId,
      kind: "stage",
      title: title.trim(),
      body: description.trim(),
      workflow_state: workflowStateValue,
      stage: {
        description: description.trim(),
        guide_markdown: guideValue,
        color_token: null,
        icon: null,
        policy: {
          allowed_from: [],
          allowed_to: [],
          entry_criteria: [],
          exit_criteria: [],
          required_artifacts: [],
          required_checks: [],
          satisfying_states: [],
          approval_policy: "none",
          approval_condition: null,
          executor_override: null,
          wip_limit: null,
          advance_on_complete: null,
          runtime_controlled: false,
          allow_decompose: false,
          allow_browser: null,
          allow_skills: null,
          allowed_skills: [],
        },
        default_executor_profile_id: executorId,
        default_reviewer_profile_id: reviewerId,
        retry_policy: retryPolicy(2),
        policy_version: 1,
      },
    };
    try {
      await onCreate(input);
      onClose();
    } catch {
      // The shared error banner carries the actionable message.
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogFrame title="Add stage" onClose={onClose}>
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
        <label>
          Workflow state
          <input
            value={workflowState}
            onChange={(event) => setWorkflowState(event.currentTarget.value)}
            placeholder={stateFromTitle(title)}
          />
        </label>
        <label>
          Description
          <textarea
            value={description}
            onChange={(event) => setDescription(event.currentTarget.value)}
            rows={3}
          />
        </label>
        <label>
          Guide
          <textarea
            value={guide}
            onChange={(event) => setGuide(event.currentTarget.value)}
            rows={3}
          />
        </label>
        <p className="field-hint">
          Guide is optional. It shows under the stage name — clamped to two
          lines on the board, in full here. Workflow state is derived from the
          name when left blank.
        </p>
        <ProfileSelects
          executorId={executorId}
          reviewerId={reviewerId}
          onExecutorChange={setExecutorId}
          onReviewerChange={setReviewerId}
        />
        <footer className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={pending || !canSubmit}
          >
            {pending ? "Creating" : "Create stage"}
          </button>
        </footer>
      </form>
    </DialogFrame>
  );
}
