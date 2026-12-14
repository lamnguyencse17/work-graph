import {
  boardTemplateSchema,
  stageNodeSchema,
  type ApprovalPolicy,
  type BoardTemplate,
  type Column,
  type StageNode,
} from "@work-graph/contracts";
import {
  createDefaultColumns,
  DEFAULT_BOARD_STATES,
} from "@work-graph/workflow";

/**
 * The template names live in the HTTP contract: the web form chooses from the
 * same list the seeder branches on, and both read it from one place.
 */
export const BOARD_TEMPLATES = boardTemplateSchema.options;
export type { BoardTemplate };

/**
 * The default board is the six stages the board view can actually draw, in
 * board order. Their policy, guides and colours come from
 * `createDefaultColumns`, which remains the single definition of the template.
 */
const DEFAULT_TEMPLATE_STATES = DEFAULT_BOARD_STATES;

export interface BoardStageSpec {
  readonly name: string;
  readonly workflow_state: string;
}

const DEFINITION_OF_DONE_GUIDE =
  "Work is finished here. It enters Done only when the definition of done is met: the acceptance criteria and required evidence are complete.";

const SCRATCH_GUIDE =
  "Describe what belongs in this stage and what has to be true before work leaves it.";

const SCRATCH_TRANSITION_SOURCES = [
  "triage",
  "ready",
  "running",
  "review",
  "done",
  "archived",
] as const;

export function stageNodeFromColumn(
  column: Column,
  order: number,
  now: string,
): StageNode {
  return stageNodeSchema.parse({
    id: column.id,
    board_id: column.board_id,
    kind: "stage",
    title: column.name,
    body: column.description,
    workflow_state: column.workflow_state,
    stage_node_id: null,
    order,
    stage: {
      description: column.description,
      guide_markdown: column.guide_markdown,
      color_token: column.color_token,
      icon: column.icon,
      policy: column.policy,
      default_executor_profile_id: column.default_executor_profile_id,
      default_reviewer_profile_id: column.default_reviewer_profile_id,
      retry_policy: column.retry_policy,
      policy_version: column.policy_version,
    },
    metadata: {},
    created_at: now,
    updated_at: now,
  });
}

function defaultTemplateStages(boardId: string, now: string): StageNode[] {
  const columns = createDefaultColumns(boardId);
  const shipped = new Set<string>(DEFAULT_TEMPLATE_STATES);

  return DEFAULT_TEMPLATE_STATES.map((state, order) => {
    const column = columns.find(
      (candidate) => candidate.workflow_state === state,
    );

    if (column === undefined) {
      throw new Error(
        `createDefaultColumns no longer defines the ${state} stage`,
      );
    }

    // The specs are written for the full nine-stage workflow. A six-stage board has to
    // drop the transition targets it does not create, or a stage offers to move work to
    // a state with no column and the transition is refused at the far end.
    return stageNodeFromColumn(
      {
        ...column,
        policy: {
          ...column.policy,
          allowed_from: column.policy.allowed_from.filter((target) =>
            shipped.has(target),
          ),
          allowed_to: column.policy.allowed_to.filter((target) =>
            shipped.has(target),
          ),
        },
      },
      order,
      now,
    );
  });
}

function scratchStage(
  boardId: string,
  spec: BoardStageSpec,
  order: number,
  definitionOfDone: boolean,
  now: string,
  /**
   * The states this board actually draws. A stage that offered a move to a
   * state with no lane would have its transition refused at the far end, which
   * is the defect the default template filters out; a scratch board has to hold
   * the same rule, including the single-lane case where nothing follows.
   */
  shipped: ReadonlySet<string>,
): StageNode {
  return stageNodeSchema.parse({
    id: `s_${boardId}_${spec.workflow_state}_${order}`,
    board_id: boardId,
    kind: "stage",
    title: spec.name,
    body: definitionOfDone
      ? "The definition of done for this board."
      : `What "${spec.name}" means for this board.`,
    workflow_state: spec.workflow_state,
    stage_node_id: null,
    order,
    stage: {
      description: definitionOfDone
        ? "Work is complete only when the definition of done is met."
        : `Work in ${spec.name}.`,
      guide_markdown: definitionOfDone
        ? DEFINITION_OF_DONE_GUIDE
        : SCRATCH_GUIDE,
      color_token: definitionOfDone ? "emerald" : null,
      icon: definitionOfDone ? "circle-check" : null,
      policy: {
        allowed_from: definitionOfDone
          ? [...SCRATCH_TRANSITION_SOURCES]
          : [spec.workflow_state],
        allowed_to: definitionOfDone
          ? ["archived"].filter((target) => shipped.has(target))
          : [],
        entry_criteria: [],
        exit_criteria: definitionOfDone ? ["definition_of_done_met"] : [],
        required_artifacts: [],
        required_checks: [],
        satisfying_states: definitionOfDone ? ["done"] : [],
        approval_policy: "none",
        approval_condition: null,
        executor_override: null,
        wip_limit: null,
        runtime_controlled: false,
      },
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      retry_policy: {},
      policy_version: 1,
    },
    metadata: {},
    created_at: now,
    updated_at: now,
  });
}

/**
 * A domain template.
 *
 * The four domain boards keep the workflow *vocabulary* the engine already
 * understands — `triage`, `ready`, `running`, `review`, `done`, `archived` — so
 * the runtime's advance-on-complete, readiness, WIP and review rules apply
 * without a second machine. What changes is the domain: each stage's name,
 * guide, required artifacts and required checks are written for that kind of
 * work, and a board that is not about code carries no code checks. A review
 * stage on a research board asks for a source list and traceable claims, not for
 * `unit` and `typecheck`.
 */
interface DomainStageSpec {
  readonly name: string;
  readonly workflow_state: string;
  readonly description: string;
  readonly guide: string;
  readonly color: string;
  readonly icon: string;
  readonly allowed_from: readonly string[];
  readonly allowed_to: readonly string[];
  readonly required_artifacts?: readonly string[];
  readonly required_checks?: readonly string[];
  readonly exit_criteria?: readonly string[];
  readonly satisfying_states?: readonly string[];
  readonly approval_policy?: ApprovalPolicy;
  readonly wip_limit?: number | null;
  readonly advance_on_complete?: string | null;
  readonly runtime_controlled?: boolean;
}

interface DomainTemplate {
  readonly label: string;
  readonly stages: readonly DomainStageSpec[];
}

const DOMAIN_TEMPLATES: Record<
  "software" | "research" | "writing" | "ops",
  DomainTemplate
> = {
  software: {
    label: "Software engineering",
    stages: [
      {
        name: "Intake",
        workflow_state: "triage",
        description: "A defect, change or idea that has not been scoped yet.",
        guide:
          "Name the behaviour that is wrong or wanted, the repository it lives in, and the smallest change that would settle it. Move work to Ready once the target file or service is known.",
        color: "slate",
        icon: "inbox",
        allowed_from: ["triage"],
        allowed_to: ["ready", "archived"],
        advance_on_complete: "ready",
      },
      {
        name: "Ready to implement",
        workflow_state: "ready",
        description: "Scoped work with a known change surface.",
        guide:
          "Confirm the acceptance criteria, the failing test that will prove the fix, and the branch or worktree the change lands in. Start only while the lane has a free slot.",
        color: "cyan",
        icon: "circle-play",
        allowed_from: ["ready"],
        allowed_to: ["running", "triage", "archived"],
      },
      {
        name: "Implementing",
        workflow_state: "running",
        description: "A run is writing the change.",
        guide:
          "Change only what the acceptance criteria require. Keep the diff reviewable, run the focused test before claiming the work is done, and propose Review with the diff summary and the test output.",
        color: "green",
        icon: "activity",
        allowed_from: ["running"],
        allowed_to: ["review", "triage", "archived"],
        wip_limit: 3,
        runtime_controlled: true,
        advance_on_complete: "review",
      },
      {
        name: "Code review",
        workflow_state: "review",
        description: "Independent verification of a change.",
        guide:
          "Read the diff, check the acceptance criteria against it, and run the required checks yourself. Approve with evidence or send it back with the exact finding. Never approve your own worker run.",
        color: "violet",
        icon: "shield-check",
        allowed_from: ["review"],
        allowed_to: ["done", "running", "triage", "archived"],
        required_artifacts: ["diff_summary", "test_result"],
        required_checks: ["unit", "typecheck"],
        exit_criteria: ["review_decision_recorded"],
        approval_policy: "reviewer_required",
        wip_limit: 3,
        runtime_controlled: true,
      },
      {
        name: "Merged",
        workflow_state: "done",
        description: "The change landed with its evidence.",
        guide:
          "Record the merged commit and the verification that ran against it. Archive only when the board no longer needs the card.",
        color: "emerald",
        icon: "circle-check",
        allowed_from: ["done"],
        allowed_to: ["archived", "triage"],
        exit_criteria: ["completion_evidence_recorded"],
        satisfying_states: ["done"],
        approval_policy: "human_required",
      },
      {
        name: "Archived",
        workflow_state: "archived",
        description: "History, kept out of the active queues.",
        guide:
          "Keep the record and its evidence intact. Restore to Intake only by an explicit operator action.",
        color: "zinc",
        icon: "archive",
        allowed_from: ["archived"],
        allowed_to: ["triage"],
      },
    ],
  },
  research: {
    label: "Research and synthesis",
    stages: [
      {
        name: "Question",
        workflow_state: "triage",
        description: "A question worth answering, before any reading.",
        guide:
          "Write the question so that an answer could disagree with it, name who is asking, and say what decision the answer informs. Move it to Sources ready once the question is bounded.",
        color: "slate",
        icon: "inbox",
        allowed_from: ["triage"],
        allowed_to: ["ready", "archived"],
        advance_on_complete: "ready",
      },
      {
        name: "Sources ready",
        workflow_state: "ready",
        description: "The reading list for one bounded question.",
        guide:
          "List the primary sources you will read and what each one is expected to settle. Prefer primary material over commentary; record dates, because a stale source is not evidence.",
        color: "cyan",
        icon: "library",
        allowed_from: ["ready"],
        allowed_to: ["running", "triage", "archived"],
      },
      {
        name: "Synthesizing",
        workflow_state: "running",
        description: "Reading and writing the synthesis.",
        guide:
          "Answer the question itself, not the neighbourhood of it. Every claim carries the source that supports it, and disagreement between sources is reported rather than averaged away.",
        color: "green",
        icon: "book-open",
        allowed_from: ["running"],
        allowed_to: ["review", "triage", "archived"],
        wip_limit: 2,
        runtime_controlled: true,
        advance_on_complete: "review",
      },
      {
        name: "Peer review",
        workflow_state: "review",
        description: "Independent check of the synthesis.",
        guide:
          "Trace each claim back to its source and flag any that the source does not support. Check that the question is answered and that conflicting evidence is stated. Do not rewrite the synthesis; return findings.",
        color: "violet",
        icon: "shield-check",
        allowed_from: ["review"],
        allowed_to: ["done", "running", "triage", "archived"],
        required_artifacts: ["source_list", "synthesis"],
        required_checks: ["sources_cited", "claims_traceable"],
        exit_criteria: ["review_decision_recorded"],
        approval_policy: "reviewer_required",
        wip_limit: 2,
        runtime_controlled: true,
      },
      {
        name: "Published",
        workflow_state: "done",
        description: "The synthesis answers its question with evidence.",
        guide:
          "Record where the answer was published and which version of the sources it used. A published answer that later evidence contradicts is reopened, not silently edited.",
        color: "emerald",
        icon: "circle-check",
        allowed_from: ["done"],
        allowed_to: ["archived", "triage"],
        exit_criteria: ["completion_evidence_recorded"],
        satisfying_states: ["done"],
        approval_policy: "human_required",
      },
      {
        name: "Archived",
        workflow_state: "archived",
        description: "Reading kept for later questions.",
        guide:
          "Keep the sources and the synthesis intact. Restore to Question only by an explicit operator action.",
        color: "zinc",
        icon: "archive",
        allowed_from: ["archived"],
        allowed_to: ["triage"],
      },
    ],
  },
  writing: {
    label: "Content and writing",
    stages: [
      {
        name: "Brief",
        workflow_state: "triage",
        description: "The ask, the audience and the angle.",
        guide:
          "Say who reads this, what they should be able to do afterwards, and the one idea the piece delivers. Move to Draft ready once the angle and the length are agreed.",
        color: "slate",
        icon: "inbox",
        allowed_from: ["triage"],
        allowed_to: ["ready", "archived"],
        advance_on_complete: "ready",
      },
      {
        name: "Draft ready",
        workflow_state: "ready",
        description: "An outline the draft can be written from.",
        guide:
          "Outline the argument in the order a reader needs it, and gather the facts each section depends on. An outline that needs research is not ready; name the research instead.",
        color: "cyan",
        icon: "list-checks",
        allowed_from: ["ready"],
        allowed_to: ["running", "triage", "archived"],
      },
      {
        name: "Drafting",
        workflow_state: "running",
        description: "A run is writing the draft.",
        guide:
          "Write the whole piece before polishing any of it. Keep the promised length, keep the opening short, and leave the facts the brief asked for in place rather than approximating them.",
        color: "green",
        icon: "pen-line",
        allowed_from: ["running"],
        allowed_to: ["review", "triage", "archived"],
        wip_limit: 2,
        runtime_controlled: true,
        advance_on_complete: "review",
      },
      {
        name: "Editorial review",
        workflow_state: "review",
        description: "Independent edit against the brief.",
        guide:
          "Check the draft against the brief: audience, angle, length, and the facts it promised. Cut what does not serve the one idea. Return findings rather than rewriting the author's voice.",
        color: "violet",
        icon: "shield-check",
        allowed_from: ["review"],
        allowed_to: ["done", "running", "triage", "archived"],
        required_artifacts: ["draft", "style_check"],
        required_checks: ["voice_consistency", "readability"],
        exit_criteria: ["review_decision_recorded"],
        approval_policy: "reviewer_required",
        wip_limit: 2,
        runtime_controlled: true,
      },
      {
        name: "Published",
        workflow_state: "done",
        description: "The piece is live against its brief.",
        guide:
          "Record where it was published and the version that shipped. A correction is a new card that links back to this one.",
        color: "emerald",
        icon: "circle-check",
        allowed_from: ["done"],
        allowed_to: ["archived", "triage"],
        exit_criteria: ["completion_evidence_recorded"],
        satisfying_states: ["done"],
        approval_policy: "human_required",
      },
      {
        name: "Archived",
        workflow_state: "archived",
        description: "Published work kept for reference.",
        guide:
          "Keep the published version and its brief. Restore to Brief only by an explicit operator action.",
        color: "zinc",
        icon: "archive",
        allowed_from: ["archived"],
        allowed_to: ["triage"],
      },
    ],
  },
  ops: {
    label: "Operations and triage",
    stages: [
      {
        name: "Intake",
        workflow_state: "triage",
        description: "An alert, request or incident report.",
        guide:
          "Record what is degraded, who is affected, and when it started. An incident with an active customer impact goes to Runbook ready at once; anything else waits for the next triage slot.",
        color: "slate",
        icon: "inbox",
        allowed_from: ["triage"],
        allowed_to: ["ready", "archived"],
        advance_on_complete: "ready",
      },
      {
        name: "Runbook ready",
        workflow_state: "ready",
        description: "A known procedure for a known problem.",
        guide:
          "Name the runbook, the access it needs, and the check that will prove the fix worked. If no runbook covers this, the first task is writing one.",
        color: "cyan",
        icon: "book-check",
        allowed_from: ["ready"],
        allowed_to: ["running", "triage", "archived"],
      },
      {
        name: "Executing",
        workflow_state: "running",
        description: "The procedure is running.",
        guide:
          "Follow the runbook exactly and record every deviation as it happens. Keep a rollback step ready before you change a shared system, and stop if the observed state differs from the one the runbook assumes.",
        color: "green",
        icon: "terminal",
        allowed_from: ["running"],
        allowed_to: ["review", "triage", "archived"],
        wip_limit: 3,
        runtime_controlled: true,
        advance_on_complete: "review",
      },
      {
        name: "Verification",
        workflow_state: "review",
        description: "The fix is checked, not assumed.",
        guide:
          "Run the check the runbook names, and read the state back yourself rather than trusting the change said it succeeded. Confirm the rollback path still exists before closing an incident.",
        color: "violet",
        icon: "shield-check",
        allowed_from: ["review"],
        allowed_to: ["done", "running", "triage", "archived"],
        required_artifacts: ["change_log", "verification_evidence"],
        required_checks: ["rollback_plan", "verification_recorded"],
        exit_criteria: ["review_decision_recorded"],
        approval_policy: "reviewer_required",
        wip_limit: 3,
        runtime_controlled: true,
      },
      {
        name: "Resolved",
        workflow_state: "done",
        description: "The service is back and the evidence says so.",
        guide:
          "Record the verification output and the time service returned. A follow-up that would prevent a recurrence is its own card on this board.",
        color: "emerald",
        icon: "circle-check",
        allowed_from: ["done"],
        allowed_to: ["archived", "triage"],
        exit_criteria: ["completion_evidence_recorded"],
        satisfying_states: ["done"],
        approval_policy: "human_required",
      },
      {
        name: "Archived",
        workflow_state: "archived",
        description: "Closed incidents, kept for the next one.",
        guide:
          "Keep the timeline, the change log and the verification. Restore to Intake only by an explicit operator action.",
        color: "zinc",
        icon: "archive",
        allowed_from: ["archived"],
        allowed_to: ["triage"],
      },
    ],
  },
};

export type DomainBoardTemplate = keyof typeof DOMAIN_TEMPLATES;

function isDomainTemplate(
  template: BoardTemplate,
): template is DomainBoardTemplate {
  return template in DOMAIN_TEMPLATES;
}

function domainTemplateStages(
  boardId: string,
  spec: DomainTemplate,
  now: string,
): StageNode[] {
  return spec.stages.map((stage, order) =>
    stageNodeSchema.parse({
      id: `s_${boardId}_${stage.workflow_state}_${order}`,
      board_id: boardId,
      kind: "stage",
      title: stage.name,
      body: stage.description,
      workflow_state: stage.workflow_state,
      stage_node_id: null,
      order,
      stage: {
        description: stage.description,
        guide_markdown: stage.guide,
        color_token: stage.color,
        icon: stage.icon,
        policy: {
          allowed_from: [...stage.allowed_from],
          allowed_to: [...stage.allowed_to],
          entry_criteria: [],
          exit_criteria: [...(stage.exit_criteria ?? [])],
          required_artifacts: [...(stage.required_artifacts ?? [])],
          required_checks: [...(stage.required_checks ?? [])],
          satisfying_states: [...(stage.satisfying_states ?? [])],
          approval_policy: stage.approval_policy ?? "none",
          approval_condition: null,
          executor_override: null,
          wip_limit: stage.wip_limit ?? null,
          advance_on_complete: stage.advance_on_complete ?? null,
          runtime_controlled: stage.runtime_controlled ?? false,
          allow_decompose: null,
          allow_browser: null,
          allow_skills: null,
          allowed_skills: [],
        },
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
      metadata: {},
      created_at: now,
      updated_at: now,
    }),
  );
}

/** What a template creates, for a form that has to describe it before it exists. */
export function describeDomainTemplates(): ReadonlyArray<{
  readonly template: DomainBoardTemplate;
  readonly label: string;
  readonly stages: readonly string[];
}> {
  return Object.entries(DOMAIN_TEMPLATES).map(([template, spec]) => ({
    template: template as DomainBoardTemplate,
    label: spec.label,
    stages: spec.stages.map((stage) => stage.name),
  }));
}

/**
 * The stages a new board starts with.
 *
 * `default` is the six-stage template, the four domain templates are the same
 * machine with that domain's stages, and `scratch` is a single Done stage whose
 * policy marks it as the definition of done. Explicit `stages` replace any
 * template in the order the caller gave.
 */
export function buildBoardStages(
  boardId: string,
  template: BoardTemplate,
  stages: readonly BoardStageSpec[] | undefined,
  now: string,
): StageNode[] {
  if (stages === undefined || stages.length === 0) {
    if (template === "default") return defaultTemplateStages(boardId, now);
    if (isDomainTemplate(template)) {
      return domainTemplateStages(boardId, DOMAIN_TEMPLATES[template], now);
    }
    return [
      scratchStage(
        boardId,
        { name: "Done", workflow_state: "done" },
        0,
        true,
        now,
        new Set(["done"]),
      ),
    ];
  }

  const shipped = new Set(stages.map((spec) => spec.workflow_state));
  return stages.map((spec, order) =>
    scratchStage(boardId, spec, order, false, now, shipped),
  );
}
