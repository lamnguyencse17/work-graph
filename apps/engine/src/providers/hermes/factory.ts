import { effortForRole, type Run, type WorkNode } from "@work-graph/contracts";
import { resolveBinaryPath } from "../binary-lookup";
import { compileProviderBrief, resolveBriefProfile } from "../shared/brief";
import { hermesToolGrant } from "./grant";
import { expressToolsets, toolsetRefusal } from "./toolsets";
import {
  grantedBrowserAccess,
  laneAllowedSkills,
  laneSkillsGranted,
  laneToolAccess,
} from "../shared/lane-access";
import type { SkillEntry } from "../../skills/catalog";
import type { GraphRepository } from "../../graph/repository";
import { ProviderRunError, type RunProvider } from "../../runtime/provider";
import type { CommentRepository } from "../../comments/repository";
import type { RunRepository } from "../../runs/repository";
import {
  createHermesCommandRunner,
  HermesDiscoveryError,
  resolveHermesProfile,
  type HermesProfileSnapshot,
} from "./discovery";
import { HermesProvider } from "./provider";

/** A question's own ceiling: it answers once, it does not work the card. */
const QUESTION_BUDGET_SECONDS = 120;

export interface HermesRuntimeConfig {
  readonly binary: string;
  readonly profile: string;
  readonly toolsets: string;
  readonly maxTurns: number;
  readonly runBudgetSeconds: number;
  readonly rawRoot: string;
  readonly discoverProfile?: () => Promise<HermesProfileSnapshot>;
}

export type HermesProviderFactory = (input: {
  readonly run: Run;
  readonly node: WorkNode;
}) => Promise<RunProvider | null>;

interface FactoryDependencies {
  readonly graph: GraphRepository;
  readonly runs: RunRepository;
  /** Optional so a factory built without a thread still compiles briefs. */
  readonly comments?: CommentRepository;
  /**
   * The requested names are only sent for a skill this install actually has for
   * this adapter. Absent means no catalog was wired: the lane's names pass through
   * and the CLI is left to resolve them.
   */
  readonly skills?: () => readonly SkillEntry[];
}

/** Creates Hermes only for Hermes runs; other platforms keep their provider. */
export function createHermesProviderFactory(
  dependencies: FactoryDependencies,
  config: HermesRuntimeConfig,
): HermesProviderFactory {
  // Resolved per run: a CLI installed while the app is open must work on the next run
  // rather than after a restart, which is how the Claude probe already behaves.
  const binary = () => resolveBinaryPath(config.binary).path;
  const discover = () =>
    config.discoverProfile?.() ??
    resolveHermesProfile(config.profile, createHermesCommandRunner(binary()));

  return async ({ run, node }) => {
    if (run.platform !== "hermes") return null;
    let discovered: HermesProfileSnapshot;
    try {
      discovered = await discover();
    } catch (error) {
      if (error instanceof HermesDiscoveryError) {
        throw new ProviderRunError("executor_unavailable", "non_retriable", {
          platform: "hermes",
          reason: "the Hermes CLI could not be read",
          binary: binary(),
        });
      }
      throw error;
    }
    const snapshot: HermesProfileSnapshot = {
      ...discovered,
      name: config.profile,
      model: run.model,
    };
    // Decision B: the profile's grant decides the toolsets, inside the operator's
    // configuration. The ceiling is what the engine was started with, so a profile can
    // narrow it and can never widen it.
    const ceiling = config.toolsets
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    // A run sits in a lane, and the lane may grant browser or skill access that
    // the profile's defaults withheld. Read live, like the profile: a lane edited
    // before the run executes is the lane the run is given.
    const laneColumn = () =>
      node.stage_node_id === null
        ? null
        : dependencies.graph.getStageColumn(node.stage_node_id);
    // The skills this lane preloads, filtered to what this install has for
    // Hermes. An empty selection means the `skills` toolset is the grant, not a
    // named preload, so nothing is passed; a name Hermes does not have is left
    // out rather than handed to a CLI that would refuse it.
    const laneSkillNames = (): string[] => {
      const column = laneColumn();
      if (laneSkillsGranted(column) !== true) return [];
      const wanted = laneAllowedSkills(column);
      if (wanted.length === 0) return [];
      const catalog = dependencies.skills?.();
      if (catalog === undefined) return [...wanted];
      const available = new Set(
        catalog
          .filter((entry) => entry.source === "hermes")
          .map((entry) => entry.name),
      );
      return wanted.filter((name) => available.has(name));
    };
    return new HermesProvider({
      binary: binary(),
      profile: snapshot,
      toolsets: () => {
        const executorProfile = resolveBriefProfile(dependencies.graph, run);
        const grant = hermesToolGrant(
          executorProfile.tool_permissions,
          laneToolAccess(laneColumn()),
        );
        const expression = expressToolsets(grant, ceiling);
        const refusal = toolsetRefusal(expression, executorProfile);
        if (refusal !== null) {
          throw new ProviderRunError(
            "invalid_provider_configuration",
            "non_retriable",
            { reason: refusal },
          );
        }
        return expression.toolsets.join(",");
      },
      // A lane that grants skills preloads the ones it names. The list is read
      // when argv is built, like everything else.
      skills: () => laneSkillNames().join(","),
      maxTurns: config.maxTurns,
      runBudgetSeconds: config.runBudgetSeconds,
      rawRoot: config.rawRoot,
      // Lazy for the same reason the brief is: the profile is read when the run
      // executes, so a profile that has gone since fails there with the reason.
      // Per model, not per profile: a run asks for the level its own model names.
      effort: () =>
        effortForRole(
          resolveBriefProfile(dependencies.graph, run),
          run.role,
          run.model,
        ),
      // The profile is resolved when the brief is compiled, not when the provider
      // is built: a run whose immutable profile has gone must fail at execution
      // with that reason, which is where the adapter already reports it.
      brief: ({ workspacePath }) => {
        // The toolset string now comes from this profile (see `toolsets` above), so
        // what the brief adds is the per-tool list inside the groups the CLI was given:
        // Hermes toolsets cannot express "read but not write", and the brief is where a
        // narrowed grant is stated.
        const executorProfile = resolveBriefProfile(dependencies.graph, run);
        const grant = hermesToolGrant(
          executorProfile.tool_permissions,
          laneToolAccess(laneColumn()),
        );
        return compileProviderBrief({
          graph: dependencies.graph,
          runs: dependencies.runs,
          run,
          ...(dependencies.comments === undefined
            ? {}
            : { comments: dependencies.comments }),
          node,
          workspacePath,
          executorProfile,
          // The preloaded skills are named in the brief: a model told it may use
          // skills, and not which are already loaded, goes looking for them.
          availableTools: [
            ...grant.granted,
            ...laneSkillNames().map((name) => `preloaded skill "${name}"`),
          ],
          deniedTools: grant.denied,
          withheld: grant.withheld,
          browserAccess: grantedBrowserAccess(grant.granted),
        });
      },
    });
  };
}

/**
 * A provider that answers one question and stops.
 *
 * A question is not a run: it changes nothing, so it is given one file — the
 * snapshot — and the narrowest toolset the CLI accepts, on a budget of its own. It
 * shares the adapter's discovery and environment so the answer comes from the same
 * binary and profile an ordinary run would use, rather than a second CLI path that
 * could drift.
 */
export async function createHermesQuestionProvider(
  config: HermesRuntimeConfig,
  input: {
    readonly model: string;
    readonly prompt: (workspacePath: string) => string;
    /**
     * Where this question's raw stream and brief are written. Per question, because
     * the provider writes them `wx` and a second question in the same process would
     * otherwise collide with the first one's directory.
     */
    readonly rawRoot: string;
  },
): Promise<RunProvider> {
  const binary = () => resolveBinaryPath(config.binary).path;
  const discovered =
    config.discoverProfile?.() ??
    resolveHermesProfile(config.profile, createHermesCommandRunner(binary()));
  return new HermesProvider({
    binary: binary(),
    profile: {
      ...(await discovered),
      name: config.profile,
      model: input.model,
    },
    // No tools at all: the snapshot is in the prompt, so a question has nothing to
    // read and no way to reach the card, the workspace, or the machine.
    toolsets: () => "",
    allowNoToolsets: true,
    maxTurns: 1,
    runBudgetSeconds: QUESTION_BUDGET_SECONDS,
    rawRoot: input.rawRoot,
    brief: ({ workspacePath }) => input.prompt(workspacePath),
  });
}
