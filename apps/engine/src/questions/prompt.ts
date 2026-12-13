import type { Run, WorkNode } from "@work-graph/contracts";

/** What a question is answered against: read once, written down, never fed back. */
export interface QuestionSnapshot {
  readonly node: WorkNode;
  readonly latestRun: Run | null;
  /** The files the person attached to this question. */
  readonly attachments?: readonly {
    readonly name: string;
    readonly media_type: string;
    readonly size_bytes: number;
  }[];
  /**
   * Whether this answerer is handed the image itself. A text-only answerer gets the
   * name and must say so rather than describe a picture it never saw.
   */
  readonly seesImages?: boolean;
  readonly artifacts: readonly {
    readonly name: string;
    readonly sizeBytes: number;
    /**
     * The file itself, as it was read for this question. `null` when the file is
     * gone: a question is answered from what the engine can show the model, never
     * from a name it is left to imagine.
     */
    readonly content?: string | null;
  }[];
}

const BODY_LIMIT = 12_000;
/** One file's share of a question, and the whole set's, so an answer stays cheap. */
const FILE_LIMIT = 12_000;
const FILES_BUDGET = 36_000;

function clipped(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… clipped here: the card's own text continues; this is a question, not the brief.`;
}

/**
 * The snapshot a question is answered against, as the model receives it.
 *
 * It is the card as it stands — title, body, acceptance criteria — plus what the
 * latest run concluded and which files it left. It is deliberately not the brief:
 * the brief is what a run that *changes* the card is given, and a question changes
 * nothing, so it must not read as if it could.
 */
export function questionContext(snapshot: QuestionSnapshot): string {
  const {
    node,
    latestRun,
    artifacts,
    attachments = [],
    seesImages = false,
  } = snapshot;
  const lines = [
    `# ${node.title}`,
    "",
    `Lane: ${node.workflow_state}`,
    "",
    "## The card",
    "",
    clipped(
      node.body.trim() === "" ? "(the card has no body yet)" : node.body.trim(),
      BODY_LIMIT,
    ),
  ];
  if (node.acceptance_criteria.length > 0) {
    lines.push("", "## Acceptance criteria", "");
    for (const criterion of node.acceptance_criteria) {
      lines.push(`- ${criterion}`);
    }
  }
  if (latestRun !== null) {
    lines.push(
      "",
      "## The latest run",
      "",
      `Run ${latestRun.id} (${latestRun.role}) ended ${latestRun.status}: ${latestRun.exit_reason ?? "no reason recorded"}.`,
    );
    if (latestRun.usage !== null) {
      // Usage is a JSON record by contract; a token count that is not a number
      // is not worth quoting as one.
      const inputTokens = latestRun.usage.input_tokens;
      const outputTokens = latestRun.usage.output_tokens;
      if (typeof inputTokens === "number" && typeof outputTokens === "number") {
        lines.push(
          "",
          `It used ${inputTokens} input and ${outputTokens} output tokens.`,
        );
      }
    }
  } else {
    lines.push("", "## The latest run", "", "This card has not run yet.");
  }
  if (artifacts.length > 0) {
    lines.push("", "## Files the latest run left", "");
    let spent = 0;
    for (const artifact of artifacts) {
      const content = artifact.content ?? null;
      if (content === null) {
        lines.push(
          `- ${artifact.name} (${artifact.sizeBytes} bytes; the file could not be read)`,
        );
        continue;
      }
      if (spent >= FILES_BUDGET) {
        lines.push(
          `- ${artifact.name} (${artifact.sizeBytes} bytes; not included, this snapshot is full)`,
        );
        continue;
      }
      // The content is the point: a question like "what triggers this?" is
      // answered from the report, and a name and a byte count answer nothing.
      const shown =
        content.length > FILE_LIMIT ? content.slice(0, FILE_LIMIT) : content;
      spent += shown.length;
      lines.push(
        "",
        `### ${artifact.name} (${artifact.sizeBytes} bytes)`,
        "",
        "```",
      );
      lines.push(shown.trimEnd());
      if (shown.length < content.length) {
        lines.push(
          "… clipped here: the rest of this file is not in the snapshot",
        );
      }
      lines.push("```");
    }
  }
  if (attachments.length > 0) {
    // A screenshot is either in front of the model or it is not. Saying which keeps
    // a text-only answerer from describing a picture it was never shown.
    lines.push("", "# Attached by the person", "");
    if (seesImages) {
      lines.push(
        "These files are attached to this message, as images, beside the question:",
      );
    } else {
      lines.push(
        "These files are attached to this message, but this answerer was handed",
        "no image — only these names. If the question needs what is in them, say",
        "that a run on this card can open the files; do not describe them.",
      );
    }
    for (const attachment of attachments) {
      lines.push(
        `- ${attachment.name} (${attachment.media_type}, ${attachment.size_bytes} bytes)`,
      );
    }
  }
  return lines.join("\n");
}

/**
 * The prompt for one side question.
 *
 * The framing is the isolation guarantee in words: this answer is read by a
 * person and nothing else, so it must not be written into the card, must not
 * invent changes, and must say when the snapshot does not answer the question.
 */
export function questionPrompt(input: {
  readonly context: string;
  readonly question: string;
}): string {
  return [
    "You are answering one question about a work card. Nobody runs after you: your",
    "answer is read by the person who asked and nothing else. It is not written into",
    "the card and it does not change the card.",
    "",
    "Answer from the snapshot below: the card and the files its latest run left. It",
    "holds no repository, no git history, no pull request, no network and no shell, so",
    "anything that happened outside the card is not in it. When the question needs one",
    "of those, name which one in one sentence and say that a run on this card can go",
    "and find it. Do not guess, and do not say the same limit in two ways. Be direct",
    "and short: two or three sentences, or a short list when the question asks for",
    "several things. Do not restate the question, and do not suggest changes to the",
    "card unless the question asks for them.",
    "",
    "# Snapshot",
    "",
    input.context,
    "",
    "# The question",
    "",
    input.question.trim(),
    "",
  ].join("\n");
}
