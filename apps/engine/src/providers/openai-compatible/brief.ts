import type { ProviderProfile, Run, WorkNode } from "@work-graph/contracts";
import type { GraphRepository } from "../../graph/repository";
import type { RunRepository } from "../../runs/repository";
import { laneToolAccess, laneSkillsGranted } from "../shared/lane-access";

/**
 * The brief an endpoint model receives.
 *
 * It is not `compileProviderBrief`: that compiler refuses an empty tool list
 * because every CLI adapter that uses it can offer tools. This transport has
 * none, and a brief that claimed otherwise would tell a model it may read a file
 * it cannot read. So this composer states the card, the acceptance criteria, the
 * workspace path and the prior attempt, then says plainly that there are no
 * tools — and names the lane grants it cannot honour for the same reason.
 */

const BODY_LIMIT_CHARS = 8_192;
const SUMMARY_LIMIT_CHARS = 8_192;

function bounded(label: string, value: string, limit: number): string {
  const text = value.trim();
  if (text === "") return "";
  const clipped =
    text.length > limit
      ? `${text.slice(0, limit)}\n[${label} clipped at ${limit} characters]`
      : text;
  return `${label}:\n${clipped}`;
}

export function composeEndpointBrief(input: {
  readonly graph: GraphRepository;
  readonly runs: RunRepository;
  readonly run: Run;
  readonly node: WorkNode;
  readonly workspacePath: string;
  readonly executorProfile: ProviderProfile;
}): string {
  const { run, node, workspacePath, executorProfile } = input;
  const column =
    node.stage_node_id === null
      ? null
      : input.graph.getStageColumn(node.stage_node_id);
  const lane = laneToolAccess(column);
  const skills = laneSkillsGranted(column) === true;

  const prior =
    run.retry_of_run_id === null || run.retry_of_run_id === undefined
      ? null
      : input.runs.completionSummary(run.retry_of_run_id);

  const sections = [
    `You are the ${run.role} for one work item on a board called a work graph.`,
    `Task: ${node.title}`,
    bounded("What the card asks for", node.body ?? "", BODY_LIMIT_CHARS),
    node.acceptance_criteria.length === 0
      ? ""
      : `Acceptance criteria:\n${node.acceptance_criteria
          .map((criterion) => `- ${criterion}`)
          .join("\n")}`,
    column === null
      ? ""
      : bounded("This stage's guide", column.guide_markdown, 2_048),
    `Workspace: ${workspacePath}. You cannot read or write it: this transport has no tools.`,
    `This transport has no tools at all. You cannot run a command, read a file, or
search the network. Answer with the deliverable itself, in full, as text.`,
    prior === null
      ? ""
      : bounded(
          "The previous attempt on this card concluded",
          prior,
          SUMMARY_LIMIT_CHARS,
        ),
    // A lane grant that this transport cannot honour is stated, not implied: a
    // model told it may browse would attempt it, and the attempt cannot happen.
    lane.browser || skills
      ? `This stage grants browser or skill access, which this transport cannot
honour. Work from the brief alone.`
      : "",
    `Executor profile: ${executorProfile.name}. Model: ${run.model}. Attempt: ${run.attempt}.`,
  ];

  return sections.filter((section) => section !== "").join("\n\n");
}
