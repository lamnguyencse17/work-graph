import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  runSchema,
  type NodeQuestion,
  type QuestionAttachment,
  type QuestionAttachmentInput,
  type Platform,
  type Run,
  type RunProviderOutput,
  type WorkNode,
} from "@work-graph/contracts";
import { resolveExecutor } from "@work-graph/workflow";
import type { GraphRepository } from "../graph/repository";
import type { WorkflowMetadataRepository } from "../workflow/repository";
import type { RunRepository } from "../runs/repository";
import type { RunProvider } from "../runtime/provider";
import { createClaudeQuestionProvider } from "../providers/claude/factory";
import {
  createHermesQuestionProvider,
  type HermesRuntimeConfig,
} from "../providers/hermes/factory";
import type { ClaudeRuntimeConfig } from "../providers/claude/factory";
import type { QuestionRepository } from "./repository";
import { questionContext, questionPrompt } from "./prompt";
import {
  NO_TERMINAL_SUMMARY,
  terminalSummary,
} from "../runtime/terminal-output";
import { systemClock, type Clock } from "../runtime/clock";
import { foldUsage } from "../runtime/usage";

/**
 * The run the provider is handed for a question.
 *
 * Providers take a `Run`; a question is not one, so this is the smallest object the
 * contract accepts and it is never stored. It stays `queued` because nothing here
 * starts or settles anything — there is no lease, no workspace registration, and no
 * row in `runs` for a reader to find.
 */
export function questionRun(input: {
  readonly node: WorkNode;
  readonly platform: Platform;
  /**
   * The clock the throwaway run is stamped with. A question run is never stored,
   * but its `created_at` is still a read of "now", so it comes from the same
   * source as every other timestamp in the process.
   */
  readonly clock: Clock;
}): Run {
  return runSchema.parse({
    id: 1,
    node_id: input.node.id,
    platform: input.platform,
    model: "question",
    executor_profile_id: "question",
    policy_version: 1,
    role: "worker",
    attempt: 1,
    status: "queued",
    retryability: "not_applicable",
    created_at: input.clock(),
  });
}

/** What one answer carries back. */
export interface QuestionAnswer {
  readonly text: string;
  readonly usage: { input_tokens: number; output_tokens: number } | null;
}

/**
 * Answers one question against a snapshot. Injectable so the route and the panel
 * can be proven without spawning a model, and so a test can assert what the model
 * was actually shown.
 */
export interface QuestionAnswerer {
  answer(input: {
    readonly node: WorkNode;
    readonly question: NodeQuestion;
    readonly signal: AbortSignal;
  }): Promise<QuestionAnswer>;
}

export interface QuestionRunnerOptions {
  readonly graph: GraphRepository;
  readonly runs: RunRepository;
  readonly workflow: WorkflowMetadataRepository;
  readonly questions: QuestionRepository;
  readonly workspaceRoot: string;
  readonly hermes?: HermesRuntimeConfig;
  readonly claude?: ClaudeRuntimeConfig;
  readonly answerer?: QuestionAnswerer;
  /** Where every timestamp this runner writes comes from. */
  readonly clock?: Clock;
  /**
   * Told when a question settles, so the board stream can carry it. The row is the
   * answer; this is only the signal that there is one to read.
   */
  /** A bookkeeping failure is reported here; it never decides a question's outcome. */
  readonly onError?: (error: unknown) => void;
  readonly notify?: (input: {
    readonly boardId: string;
    readonly nodeId: string;
    readonly questionId: string;
    readonly status: "answered" | "failed" | "cancelled";
  }) => void;
}

/** A question that produced no terminal record: a failure, never a blank success. */
class QuestionAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuestionAnswerError";
  }
}

function usageFrom(
  outputs: readonly RunProviderOutput[],
): { input_tokens: number; output_tokens: number } | null {
  // The same fold a run uses, over records that never left memory.
  const folded = foldUsage(
    outputs
      .filter((output) => output.type === "usage.recorded")
      .map((output) => ({
        usage: output.payload.usage,
      })),
  );
  if (folded === null) return null;
  return {
    input_tokens: folded.input_tokens ?? 0,
    output_tokens: folded.output_tokens ?? 0,
  };
}

/**
 * Answers a question and writes the answer down.
 *
 * Everything about this path is narrower than a run: no run row, no lease, no
 * queue, no events, no workspace but the question's own directory, and a prompt
 * built from a snapshot instead of the brief. The card cannot be changed from
 * here because there is nothing here that writes to it.
 */
export class QuestionRunner {
  private readonly running = new Map<
    string,
    { controller: AbortController; task: Promise<void> }
  >();

  private readonly clock: Clock;

  constructor(private readonly options: QuestionRunnerOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /** The rows this runner writes, so the routes read the same instance. */
  get repository(): QuestionRepository {
    return this.options.questions;
  }

  /**
   * Answers in the background and settles the row itself. The route returns the
   * queued question, so a slow model cannot hold an HTTP connection open while a
   * person watches a spinner they cannot cancel.
   */
  start(node: WorkNode, question: NodeQuestion): void {
    const controller = new AbortController();
    const task = this.answer(node, question, controller.signal)
      .catch((error: unknown) => {
        // Nothing above awaits this promise: without a catch here a throw on the
        // way out would end the engine, and the row would stay open for good.
        this.options.onError?.(error);
        this.settle(node, question.id, () =>
          this.options.questions.failed(question.id, {
            code: "QUESTION_FAILED",
            message: "The question could not be settled.",
          }),
        );
      })
      .finally(() => {
        this.running.delete(question.id);
      });
    this.running.set(question.id, { controller, task });
  }

  cancel(questionId: string): boolean {
    const entry = this.running.get(questionId);
    if (entry === undefined) return false;
    entry.controller.abort();
    return true;
  }

  /**
   * Stops every question in flight and waits for its row to settle.
   *
   * The answer writes to the question's row, so a shutdown that only closes the
   * database leaves that write landing on a closed handle — or, worse, half
   * finished. Aborting ends a provider that has stopped answering; waiting is
   * what makes the close safe.
   */
  async stop(): Promise<void> {
    const inFlight = [...this.running.values()];
    for (const entry of inFlight) entry.controller.abort();
    await Promise.allSettled(inFlight.map((entry) => entry.task));
  }

  async answer(
    node: WorkNode,
    question: NodeQuestion,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const executor = this.executorFor(node);
      if (executor === null) {
        this.settle(node, question.id, () =>
          this.options.questions.failed(question.id, {
            code: "EXECUTOR_UNAVAILABLE",
            message:
              "No executor resolves for this card, so nothing can answer.",
          }),
        );
        return;
      }
      this.options.questions.markRunning(
        question.id,
        executor.platform,
        executor.model,
      );
      const answerer = await this.answererFor(
        executor.platform,
        executor.model,
      );
      const answer = await answerer.answer({ node, question, signal });
      if (signal.aborted) {
        this.settle(node, question.id, () =>
          this.options.questions.cancelled(question.id),
        );
        return;
      }
      this.settle(node, question.id, () =>
        this.options.questions.answered(question.id, {
          answer: answer.text,
          usage: answer.usage,
        }),
      );
    } catch (error) {
      // The row is settled once and only once, so a failure that arrives after the
      // answer was written cannot relabel it: the guarded write matches nothing and
      // nothing is announced.
      if (signal.aborted) {
        this.settle(node, question.id, () =>
          this.options.questions.cancelled(question.id),
        );
        return;
      }
      this.settle(node, question.id, () =>
        this.options.questions.failed(question.id, {
          code: "QUESTION_FAILED",
          message:
            error instanceof Error && error.message !== ""
              ? error.message
              : "The model did not answer.",
        }),
      );
    }
  }

  /**
   * Writes the row and then says so. The order matters: a listener that reads the
   * row on this signal must find the answer already stored.
   */
  private settle(
    node: WorkNode,
    questionId: string,
    write: () => NodeQuestion | null,
  ): void {
    // The row is the truth and it is written first; the frame only says there is
    // something new to read. A write that matched nothing settled nothing, so it
    // announces nothing either — that is what keeps one answer to one frame.
    const settled = write();
    if (settled === null) return;
    try {
      this.options.notify?.({
        boardId: node.board_id,
        nodeId: node.id,
        questionId,
        status: settled.status as "answered" | "failed" | "cancelled",
      });
    } catch (error) {
      // Announcing is bookkeeping. It must never decide the question's outcome.
      this.options.onError?.(error);
    }
  }

  /** The executor the card's own lane resolves — the same one a run would get. */
  private executorFor(
    node: WorkNode,
  ): { platform: Platform; model: string } | null {
    if (node.stage_node_id === null) return null;
    const column = this.options.graph.getStageColumn(node.stage_node_id);
    const board = this.options.graph.getBoard(node.board_id);
    if (column === null || board === null) return null;
    const resolved = resolveExecutor({
      node,
      column,
      board,
      profiles: this.options.graph.listProviderProfiles(),
      role: "worker",
    });
    if (!resolved.ok || resolved.platform === null || resolved.model === null) {
      return null;
    }
    return { platform: resolved.platform, model: resolved.model };
  }

  private async answererFor(
    platform: Platform,
    model: string,
  ): Promise<QuestionAnswerer> {
    if (this.options.answerer !== undefined) return this.options.answerer;
    const prompt = (context: string, question: string) => () =>
      questionPrompt({ context, question });
    if (platform === "hermes" && this.options.hermes !== undefined) {
      const config = this.options.hermes;
      return {
        answer: async ({ node, question, signal }) => {
          const provider = await createHermesQuestionProvider(config, {
            model,
            prompt: prompt(
              this.contextFor(node, question, platform),
              question.body,
            ),
            rawRoot: this.rawRootFor(question.id),
          });
          return this.collect(provider, "hermes", node, question, signal);
        },
      };
    }
    if (platform === "claude" && this.options.claude !== undefined) {
      const config = this.options.claude;
      return {
        answer: async ({ node, question, signal }) => {
          const provider = await createClaudeQuestionProvider(config, {
            model,
            prompt: prompt(
              this.contextFor(node, question, platform),
              question.body,
            ),
            images: () => this.readAttachments(question),
          });
          return this.collect(provider, "claude", node, question, signal);
        },
      };
    }
    throw new Error(`No adapter answers questions on ${platform}.`);
  }

  /**
   * Where a question's attachments live. Its own directory, beside the raw stream,
   * because a name the person chose is only unique within the question that used
   * it and two screenshots can both be called "image.png".
   */
  attachmentsRootFor(questionId: string): string {
    return join(
      this.options.workspaceRoot,
      "questions",
      questionId.replace(/[^a-zA-Z0-9_-]/g, "_"),
      "attachments",
    );
  }

  /**
   * Writes the attached files down and says what they are. A name that would leave
   * the directory is refused rather than sanitised into something else: the row
   * keeps the name the person saw, so it must be a name and not a path.
   */
  storeAttachments(
    questionId: string,
    attachments: readonly QuestionAttachmentInput[],
  ): QuestionAttachment[] {
    if (attachments.length === 0) return [];
    const root = this.attachmentsRootFor(questionId);
    mkdirSync(root, { recursive: true });
    const stored: QuestionAttachment[] = [];
    const used = new Set<string>();
    for (const attachment of attachments) {
      const base = attachment.name.replace(/[^a-zA-Z0-9._-]/g, "_") || "image";
      let name = base;
      for (let suffix = 2; used.has(name); suffix += 1) {
        const dot = base.lastIndexOf(".");
        name =
          dot > 0
            ? `${base.slice(0, dot)}-${suffix}${base.slice(dot)}`
            : `${base}-${suffix}`;
      }
      used.add(name);
      const bytes = Buffer.from(attachment.data_base64, "base64");
      writeFileSync(join(root, name), bytes);
      stored.push({
        name,
        media_type: attachment.media_type,
        size_bytes: bytes.length,
      });
    }
    return stored;
  }

  /** The attached files, for a provider that can be handed an image. */
  readAttachments(
    question: NodeQuestion,
  ): { media_type: string; bytes: Buffer }[] {
    const root = this.attachmentsRootFor(question.id);
    const images: { media_type: string; bytes: Buffer }[] = [];
    for (const attachment of question.attachments) {
      try {
        images.push({
          media_type: attachment.media_type,
          bytes: readFileSync(join(root, attachment.name)),
        });
      } catch {
        // A file that is gone is a file the model was not shown; the snapshot says
        // so by name, and nothing here invents bytes for it.
      }
    }
    return images;
  }

  /** One directory per question: the provider writes its raw stream exclusively. */
  rawRootFor(questionId: string): string {
    return join(
      this.options.hermes?.rawRoot ?? join(this.options.workspaceRoot, "raw"),
      "questions",
      questionId.replace(/[^a-zA-Z0-9_-]/g, "_"),
    );
  }

  private contextFor(
    node: WorkNode,
    question: NodeQuestion,
    platform: Platform,
  ): string {
    const latestRun = this.options.runs.listRuns(node.id).at(-1) ?? null;
    const artifacts =
      latestRun === null
        ? []
        : this.options.workflow
            .listArtifacts({ nodeId: node.id })
            .filter((artifact) => artifact.run_id === latestRun.id)
            .map((artifact) => ({
              name: artifact.name,
              sizeBytes: artifact.size_bytes ?? 0,
              content: this.readArtifact(artifact.path),
            }));
    return questionContext({
      node,
      latestRun,
      artifacts,
      attachments: question.attachments,
      seesImages: platform === "claude",
    });
  }

  /**
   * The file the run left, as text. A question is answered over a snapshot, so
   * whatever the model needs to read has to be in that snapshot: handing it a name
   * and a byte count makes it answer that it cannot tell.
   */
  private readArtifact(path: string): string | null {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  }

  /**
   * Runs the provider over a directory that holds the snapshot and nothing else.
   * The synthetic run is never stored: the provider needs an id and a session
   * field, and giving it a row in `runs` is exactly the pollution this avoids.
   */
  private async collect(
    provider: RunProvider,
    platform: Platform,
    node: WorkNode,
    question: NodeQuestion,
    signal: AbortSignal,
  ): Promise<QuestionAnswer> {
    const directory = join(
      this.options.workspaceRoot,
      "questions",
      question.id.replace(/[^a-zA-Z0-9_-]/g, "_"),
    );
    mkdirSync(directory, { recursive: true, mode: 0o700 });

    const run = questionRun({ node, platform, clock: this.clock });

    const outputs: RunProviderOutput[] = [];
    for await (const output of provider.execute({
      run,
      workspacePath: directory,
      signal,
    })) {
      outputs.push(output);
    }
    const text = terminalSummary(outputs);
    if (text === null) {
      // The same rule a run settles under, with the same code a reader sees.
      throw new QuestionAnswerError(NO_TERMINAL_SUMMARY.message);
    }
    return { text, usage: usageFrom(outputs) };
  }
}
