import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { effortForRole, type Run, type WorkNode } from "@work-graph/contracts";
import { resolveBinaryPath } from "../binary-lookup";
import type { GraphRepository } from "../../graph/repository";
import { ProviderRunError, type RunProvider } from "../../runtime/provider";
import type { CommentRepository } from "../../comments/repository";
import type { RunRepository } from "../../runs/repository";
import { compileProviderBrief, resolveBriefProfile } from "../shared/brief";
import { resolveToolGrant, type LaneToolSet } from "../shared/tools";
import {
  grantedBrowserAccess,
  laneAllowedSkills,
  laneSkillsGranted,
  laneToolAccess,
  narrowSkillToolSpecs,
} from "../shared/lane-access";
import { detectClaudeCapabilities } from "./discovery";
import { ClaudeProvider } from "./provider";

const execute = promisify(execFile);
/** A question's own ceiling: it answers once, it does not work the card. */
const QUESTION_BUDGET_SECONDS = 120;
const PROBE_TIMEOUT_MS = 15_000;

/**
 * The tools a lane's browser and skill grants reach on Claude. Browser access is
 * the two network tools; skill access is the `Skill` tool, which the model calls
 * with a skill name.
 */
export const CLAUDE_LANE_TOOLS: LaneToolSet = {
  browser: ["WebFetch", "WebSearch"],
  skills: ["Skill"],
};

export interface ClaudeRuntimeConfig {
  readonly binary: string;
  readonly maxTurns: number;
  readonly maxBudgetUsd: number | null;
  readonly runBudgetSeconds: number;
  /**
   * Automatic approval is the operator's call: Claude's auto-permission mode.
   * Without it a command tool is withheld rather than granted, because nothing
   * in this path can approve a command.
   */
  readonly unattendedApprovals: boolean;
  /** Overrides the probe; a test supplies the text instead of a binary. */
  readonly probe?: () => Promise<{ version: string; helpText: string }>;
}

export type ClaudeProviderFactory = (input: {
  readonly run: Run;
  readonly node: WorkNode;
}) => Promise<RunProvider | null>;

interface FactoryDependencies {
  readonly graph: GraphRepository;
  readonly runs: RunRepository;
  /** Optional so a factory built without a thread still compiles briefs. */
  readonly comments?: CommentRepository;
}

/**
 * The installed CLI is the evidence: `--version` names the version and `--help`
 * carries the flags. A version that lacks a required flag fails here, before a
 * run is created, instead of failing mid-turn on an argv the CLI rejects.
 */
async function probeClaude(binary: string): Promise<{
  version: string;
  helpText: string;
}> {
  try {
    const [versionResult, helpResult] = await Promise.all([
      execute(binary, ["--version"], { timeout: PROBE_TIMEOUT_MS }),
      execute(binary, ["--help"], { timeout: PROBE_TIMEOUT_MS }),
    ]);
    return {
      version: versionResult.stdout.trim(),
      helpText: helpResult.stdout,
    };
  } catch {
    // Absent, unexecutable, or silent past the probe timeout: a retry would
    // spawn the same binary for the same answer, so this is not retriable.
    throw new ProviderRunError("executor_unavailable", "non_retriable", {
      platform: "claude",
      reason: "`claude --version` did not answer",
      binary,
    });
  }
}

/** Creates Claude only for Claude runs; other platforms keep their provider. */
export function createClaudeProviderFactory(
  dependencies: FactoryDependencies,
  config: ClaudeRuntimeConfig,
): ClaudeProviderFactory {
  // Resolved per call, never cached: the probe deliberately does not remember a rejection,
  // so a CLI installed while the app is open works on the next run instead of after a restart.
  const binary = () => resolveBinaryPath(config.binary).path;
  const probe = config.probe ?? (() => probeClaude(binary()));
  // Two subprocesses per probe, and the answer only changes when the installed
  // CLI does, so it is read once per process rather than once per run. Only a
  // successful answer is kept: caching a rejected promise would turn one bad
  // moment - a cold start before the CLI is on PATH, a 15 s timeout under load -
  // into executor_unavailable for the life of the process.
  let probed: { version: string; helpText: string } | null = null;
  let probing: Promise<{ version: string; helpText: string }> | null = null;
  const installed = async () => {
    if (probed !== null) return probed;
    if (probing === null) {
      probing = probe()
        .then((value) => {
          probed = value;
          return value;
        })
        .catch((error: unknown) => {
          probing = null;
          throw error;
        });
    }
    return probing;
  };

  return async ({ run: runRecord, node }) => {
    // Before the probe: a Hermes run must not spawn the Claude binary.
    if (runRecord.platform !== "claude") return null;

    const cli = await installed();
    // Detection reads the manifest the probe supports and throws when a
    // required flag is gone, so an upgraded CLI cannot silently lose a seam.
    const capabilities = detectClaudeCapabilities(cli);

    const executorProfile = resolveBriefProfile(dependencies.graph, runRecord);
    const permissions = executorProfile.tool_permissions;
    const column =
      node.stage_node_id === null
        ? null
        : dependencies.graph.getColumn(node.stage_node_id);
    const grant = resolveToolGrant({
      allowedTools: permissions.allowed_tools,
      deniedTools: permissions.denied_tools,
      filesystemScope: permissions.filesystem_scope,
      networkAccess: permissions.network_access,
      unattendedApprovals: config.unattendedApprovals,
      // Whether a human can answer an ask is the adapter's fact, not the
      // profile's: the same profile on a dialog-less adapter withholds instead.
      dialogApprovals: capabilities.permission_prompts === true,
      lane: laneToolAccess(column),
      laneTools: CLAUDE_LANE_TOOLS,
    });
    // A lane that names skills narrows `Skill` to those names. Claude's permission
    // rules carry the tool's own specifier, so a bare `Skill` would offer every
    // installed skill on a lane that chose two.
    const selectedSkills =
      laneSkillsGranted(column) === true ? laneAllowedSkills(column) : [];
    const allowedTools = narrowSkillToolSpecs(grant.granted, selectedSkills);
    const deniedTools = grant.denied;

    return new ClaudeProvider({
      binary: binary(),
      version: cli.version,
      profile: executorProfile.name,
      model: runRecord.model,
      maxTurns: config.maxTurns,
      maxBudgetUsd: config.maxBudgetUsd,
      effort: effortForRole(executorProfile, runRecord.role, runRecord.model),
      runBudgetSeconds: config.runBudgetSeconds,
      allowedTools,
      deniedTools,
      askTools: grant.ask,
      capabilities,
      prompt: ({ workspacePath }) =>
        compileProviderBrief({
          graph: dependencies.graph,
          runs: dependencies.runs,
          run: runRecord,
          ...(dependencies.comments === undefined
            ? {}
            : { comments: dependencies.comments }),
          node,
          workspacePath,
          executorProfile,
          availableTools: allowedTools,
          // Approval-class tools are usable: the child asks, a human answers.
          approvalTools: grant.ask,
          deniedTools,
          withheld: grant.withheld,
          browserAccess: grantedBrowserAccess(grant.granted),
        }),
    });
  };
}

/**
 * A provider that answers one question and stops.
 *
 * A question is not a run: it changes nothing, so it is given no tool at all and a
 * budget of its own. The probe and capability detection are the adapter's own, so a
 * CLI that cannot answer a question fails here rather than mid-answer.
 */
export async function createClaudeQuestionProvider(
  config: ClaudeRuntimeConfig,
  input: {
    readonly model: string;
    readonly prompt: (workspacePath: string) => string;
    /** The images the person attached to the question, when there are any. */
    readonly images?: () => readonly {
      readonly media_type: string;
      readonly bytes: Buffer;
    }[];
  },
): Promise<RunProvider> {
  const binary = () => resolveBinaryPath(config.binary).path;
  const cli = await (config.probe ?? (() => probeClaude(binary())))();
  const capabilities = detectClaudeCapabilities(cli);
  return new ClaudeProvider({
    binary: binary(),
    version: cli.version,
    profile: "question",
    model: input.model,
    maxTurns: 2,
    maxBudgetUsd: config.maxBudgetUsd,
    runBudgetSeconds: QUESTION_BUDGET_SECONDS,
    allowNoTools: true,
    allowedTools: [],
    deniedTools: [],
    capabilities,
    prompt: ({ workspacePath }) => input.prompt(workspacePath),
    ...(input.images === undefined ? {} : { images: input.images }),
  });
}
