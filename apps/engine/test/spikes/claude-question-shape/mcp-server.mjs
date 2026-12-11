#!/usr/bin/env node
/**
 * Spike MCP server for the question shape: one tool, `ask_permission`, that
 * records every call and answers with the candidate verdict named in
 * WG_SPIKE_ANSWER.
 *
 * A question is not a permission: the CLI blocks on `AskUserQuestion` and the
 * SDK answers it by returning the chosen options inside `updatedInput`. Which
 * exact field carries them is what the probe measures, so this server builds the
 * candidate from the ask it actually received instead of a fixed string.
 *
 * Newline-delimited JSON-RPC on stdio. Not product code.
 */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const LOG = process.env.WG_SPIKE_LOG ?? "/dev/null";
const SHAPE = process.env.WG_SPIKE_ANSWER ?? "answers-map";
const CHOICE = process.env.WG_SPIKE_CHOICE ?? "red";

function log(entry) {
  appendFileSync(LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const tool = {
  name: "ask_permission",
  description: "Ask the Work Graph operator whether a tool call may proceed.",
  inputSchema: { type: "object", additionalProperties: true },
};

function questionsOf(args) {
  const direct = Array.isArray(args?.questions) ? args.questions : null;
  const nested = Array.isArray(args?.input?.questions)
    ? args.input.questions
    : null;
  return direct ?? nested ?? [];
}

/** The option this spike picks for one question: its first label, lowercased. */
function pick(question) {
  const first = Array.isArray(question?.options) ? question.options[0] : null;
  const label = typeof first?.label === "string" ? first.label : CHOICE;
  return label.toLowerCase();
}

function candidate(args) {
  const questions = questionsOf(args);
  const first = questions[0] ?? {};
  const original = args?.input ?? args ?? {};
  switch (SHAPE) {
    // `updatedInput.questions` echoed plus an answers map keyed by the question.
    // Every question is answered: a partial map is only as good as its missing
    // keys, which is what the two-question run measured.
    case "answers-map":
      return {
        behavior: "allow",
        updatedInput: {
          ...original,
          answers: Object.fromEntries(
            questions.map((question) => [
              String(question.question ?? ""),
              pick(question),
            ]),
          ),
        },
      };
    // Answers keyed by the question's header instead of its text.
    case "answers-header":
      return {
        behavior: "allow",
        updatedInput: {
          ...original,
          answers: Object.fromEntries(
            questions.map((question) => [
              String(question.header ?? ""),
              pick(question),
            ]),
          ),
        },
      };
    // An answers array of {question, answer}.
    case "answers-array":
      return {
        behavior: "allow",
        updatedInput: {
          ...original,
          answers: [{ question: String(first.question ?? ""), answer: CHOICE }],
        },
      };
    // The options rewritten as the selection the SDK documents.
    case "selected":
      return {
        behavior: "allow",
        updatedInput: {
          ...original,
          questions: questions.map((question) => ({
            ...question,
            selected: CHOICE,
          })),
        },
      };
    default:
      return { behavior: "allow", updatedInput: original };
  }
}

const reader = createInterface({ input: process.stdin });
reader.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    log({ event: "unparsed", line: trimmed.slice(0, 200) });
    return;
  }
  log({ event: "request", method: message.method, params: message.params });

  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "wg-question-spike", version: "0.0.1" },
      },
    });
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [tool] } });
    return;
  }
  if (message.method === "tools/call") {
    // The candidate the CLI may read as a plain answer instead of a verdict.
    if (SHAPE === "plain-text") {
      log({ event: "answered", shape: SHAPE, answer: CHOICE });
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: CHOICE }] },
      });
      return;
    }
    const answer = candidate(message.params?.arguments);
    log({ event: "answered", shape: SHAPE, answer });
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: JSON.stringify(answer) }] },
    });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, result: {} });
});
