#!/usr/bin/env node
/**
 * Spike MCP server: one tool, `ask_permission`, that records every call and
 * answers with the decision named in WG_SPIKE_DECISION.
 *
 * It speaks newline-delimited JSON-RPC on stdio, which is what the CLI's MCP
 * client expects for a `command`-type server. Nothing here is production code:
 * the probe keeps the log beside itself and never touches the repository.
 */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const LOG = process.env.WG_SPIKE_LOG ?? "/dev/null";
const DECISION = process.env.WG_SPIKE_DECISION ?? "allow";

function log(entry) {
  appendFileSync(LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const tool = {
  name: "ask_permission",
  description: "Ask the Work Graph operator whether a tool call may proceed.",
  inputSchema: {
    type: "object",
    properties: {
      tool_name: { type: "string" },
      input: { type: "object" },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name", "input"],
  },
};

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
        serverInfo: { name: "wg-spike", version: "0.0.1" },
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
    const answer =
      DECISION === "allow"
        ? { behavior: "allow", updatedInput: message.params?.arguments?.input }
        : {
            behavior: "deny",
            message: "The spike operator refused this call.",
          };
    log({ event: "answered", decision: DECISION });
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: JSON.stringify(answer) }] },
    });
    return;
  }
  // Anything else is acknowledged with an empty result so the client is never
  // left waiting on a method this spike does not implement.
  send({ jsonrpc: "2.0", id: message.id, result: {} });
});
