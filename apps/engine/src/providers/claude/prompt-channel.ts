import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The prompt channel Claude Code actually consults.
 *
 * Measured on 2.1.339 (`docs/research/spike-permission-prompt-tool.md`): print
 * mode never raises a `control_request` for a permission ask, so a
 * `control_response` cannot answer one. What it does consult is an MCP tool named
 * by `--permission-prompt-tool`, registered through `--mcp-config`. That tool is
 * called with `{tool_name, input, tool_use_id}` and its text result is the
 * verdict object — `{"behavior":"allow","updatedInput":…}` or
 * `{"behavior":"deny","message":…}`.
 *
 * So this module hosts that tool. The CLI spawns a bridge script we write per
 * run; the bridge speaks MCP on its stdio and one JSON line per ask on a unix
 * socket to this process. The socket is the only new surface: owner-only mode,
 * a short path so macOS accepts it, removed when the run ends.
 */

/** The tool the CLI is told to call; `mcp__<server>__<tool>` is its naming. */
export const ASK_TOOL_QUALIFIED = "mcp__work-graph__ask_permission";
const SERVER_NAME = "work-graph";
const WINDOWS = process.platform === "win32";
const ASK_LINE_LIMIT_BYTES = 64 * 1024;
const ANSWER_TIMEOUT_MS = 10 * 60 * 1_000;

export interface PromptAsk {
  /** The CLI's `tool_use_id`, unique per ask and stable across the turn. */
  readonly id: string;
  readonly toolName: string;
  readonly input: Record<string, unknown> | null;
  /** The request as the tool received it, for the interaction's context. */
  readonly request: Record<string, unknown>;
}

export type PromptVerdict =
  | {
      readonly behavior: "allow";
      readonly updatedInput: Record<string, unknown> | null;
    }
  | { readonly behavior: "deny"; readonly message: string };

export interface PromptChannel {
  readonly mcpConfigPath: string;
  /** Resolves with the next ask; rejects when the channel closes. */
  nextAsk(): Promise<PromptAsk>;
  /** Answers the ask the bridge is holding. False when nothing crossed. */
  answer(id: string, verdict: PromptVerdict): boolean;
  close(): void;
}

/**
 * The bridge: an MCP server on stdio that forwards each ask over the socket and
 * hands the verdict back as the tool's result. It carries no logic of its own —
 * a verdict it invented would be a prompt nobody answered — and it answers every
 * request shape the CLI sends so the client is never left waiting on a method it
 * does not implement.
 */
const BRIDGE_SOURCE = `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { connect } from "node:net";

const socketPath = process.env.WG_PROMPT_SOCKET;
const DECLINE = { behavior: "deny", message: "This run cannot surface that prompt." };
let pending = null;

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\\n");
}

function ask(payload) {
  return new Promise((resolve) => {
    const request = { id: payload.tool_use_id, toolName: payload.tool_name, input: payload.input ?? null };
    let buffer = "";
    const socket = connect(socketPath);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(JSON.stringify(request) + "\\n"));
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline);
      socket.end();
      try {
        resolve(JSON.parse(line));
      } catch {
        resolve(DECLINE);
      }
    });
    socket.on("error", () => resolve(DECLINE));
    socket.on("close", () => {
      if (buffer.indexOf("\\n") === -1) resolve(DECLINE);
    });
  });
}

const reader = createInterface({ input: process.stdin });
reader.on("line", async (line) => {
  if (line.trim() === "") return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "work-graph", version: "0.0.1" },
    }});
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [{
      name: "ask_permission",
      description: "Ask the Work Graph operator whether a tool call may proceed.",
      inputSchema: { type: "object", properties: {
        tool_name: { type: "string" },
        input: { type: "object" },
        tool_use_id: { type: "string" },
      }, required: ["tool_name", "input"] },
    }] }});
    return;
  }
  if (message.method === "tools/call") {
    if (pending !== null) {
      send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: JSON.stringify(DECLINE) }] } });
      return;
    }
    pending = message.id;
    const verdict = await ask(message.params?.arguments ?? {});
    pending = null;
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: JSON.stringify(verdict) }] } });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, result: {} });
});
reader.on("close", () => process.exit(0));
`;

interface Waiter {
  readonly resolve: (ask: PromptAsk) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/**
 * One channel per run. The CLI spawns the bridge, the bridge connects, and every
 * ask waits for an answer here; an unanswered ask is denied when the run closes,
 * which is what keeps a dead run from leaving a prompt answerable.
 */
export async function startPromptChannel(): Promise<PromptChannel> {
  // macOS caps a unix socket path near 104 bytes, so the directory is created
  // under the OS temp root rather than inside a deep workspace path.
  const dir = mkdtempSync(join(tmpdir(), "wg-ask-"));
  // Windows has no unix sockets: net binds a named pipe there, and a name in the
  // pipe namespace is what both this server and the bridge connect to. The name
  // carries its own nonce because a pipe is not scoped by a directory.
  const socketPath = WINDOWS
    ? `\\\\.\\pipe\\wg-ask-${randomUUID()}`
    : join(dir, "ask.sock");
  const bridgePath = join(dir, "ask-server.mjs");
  const configPath = join(dir, "mcp.json");
  writeFileSync(bridgePath, BRIDGE_SOURCE, { mode: 0o600 });
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        mcpServers: {
          [SERVER_NAME]: {
            command: process.execPath,
            args: [bridgePath],
            env: { WG_PROMPT_SOCKET: socketPath },
          },
        },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  const held = new Map<string, Socket>();
  const queued: PromptAsk[] = [];
  const waiters: Waiter[] = [];
  let closed = false;
  const closeError = new Error("prompt channel closed");

  const server: Server = createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("error", () => {
      // The bridge dies with the child; a lost ask is denied by close(), not
      // retried into a prompt nobody is watching.
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      // One ask is bounded at 64 KiB, counted in bytes: a character is not a
      // byte, and a multibyte writer would otherwise get a free doubling of the
      // bound this check exists for. A line past it is not an ask: drop it and
      // the connection that produced it.
      if (Buffer.byteLength(buffer, "utf8") > ASK_LINE_LIMIT_BYTES) {
        buffer = "";
        socket.destroy();
        return;
      }
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line.trim() === "") continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const id = typeof parsed.id === "string" ? parsed.id : null;
        const toolName =
          typeof parsed.toolName === "string" ? parsed.toolName : null;
        if (id === null || toolName === null) continue;
        const ask: PromptAsk = {
          id,
          toolName,
          input:
            parsed.input !== null && typeof parsed.input === "object"
              ? (parsed.input as Record<string, unknown>)
              : null,
          request: {
            tool_name: toolName,
            tool_use_id: id,
            ...(parsed.input !== null && typeof parsed.input === "object"
              ? { input: parsed.input }
              : {}),
          },
        };
        held.set(id, socket);
        const waiter = waiters.shift();
        if (waiter !== undefined) {
          clearTimeout(waiter.timer);
          waiter.resolve(ask);
        } else {
          queued.push(ask);
        }
      }
    });
    socket.on("close", () => {
      for (const [id, holder] of held) {
        if (holder === socket) held.delete(id);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      // A named pipe is private to this process's user by construction; the mode is
      // only meaningful for the unix socket file.
      if (!WINDOWS) chmodSync(socketPath, 0o600);
      resolve();
    });
  });

  return {
    mcpConfigPath: configPath,
    nextAsk(): Promise<PromptAsk> {
      const ready = queued.shift();
      if (ready !== undefined) return Promise.resolve(ready);
      if (closed) return Promise.reject(closeError);
      return new Promise<PromptAsk>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("prompt ask timed out"));
        }, ANSWER_TIMEOUT_MS);
        timer.unref();
        waiters.push({ resolve, reject, timer });
      });
    },
    answer(id: string, verdict: PromptVerdict): boolean {
      const socket = held.get(id);
      if (socket === undefined) return false;
      held.delete(id);
      const payload = JSON.stringify(verdict);
      if (Buffer.byteLength(payload, "utf8") > ASK_LINE_LIMIT_BYTES)
        return false;
      socket.end(`${payload}\n`);
      return true;
    },
    close(): void {
      closed = true;
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(closeError);
      }
      for (const socket of held.values()) socket.destroy();
      held.clear();
      queued.length = 0;
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function* interleavePromptAsks(
  lines: AsyncIterable<string>,
  channel: PromptChannel | null,
): AsyncGenerator<
  | { readonly kind: "line"; readonly line: string }
  | { readonly kind: "ask"; readonly ask: PromptAsk }
> {
  if (channel === null) {
    for await (const line of lines) yield { kind: "line", line };
    return;
  }
  const iterator = lines[Symbol.asyncIterator]();
  let pendingLine = iterator.next();
  const settle = (): Promise<{ ok: true; ask: PromptAsk } | { ok: false }> =>
    channel.nextAsk().then(
      (ask) => ({ ok: true as const, ask }),
      () => ({ ok: false as const }),
    );
  // `null` once the channel is closed or the ask timed out: there is no ask side
  // left to race, and the child's output still decides the run.
  let pendingAsk: ReturnType<typeof settle> | null = settle();
  for (;;) {
    const candidates: Array<
      Promise<
        | { kind: "line"; result: IteratorResult<string> }
        | { kind: "ask"; result: { ok: true; ask: PromptAsk } | { ok: false } }
      >
    > = [pendingLine.then((result) => ({ kind: "line" as const, result }))];
    if (pendingAsk !== null) {
      candidates.push(
        pendingAsk.then((result) => ({ kind: "ask" as const, result })),
      );
    }
    const winner = await Promise.race(candidates);
    if (winner.kind === "ask") {
      // A closed channel ends the ask side only; the child keeps streaming and
      // its terminal record still decides the run.
      if (!winner.result.ok) {
        pendingAsk = null;
        continue;
      }
      pendingAsk = settle();
      yield { kind: "ask", ask: winner.result.ask };
      continue;
    }
    if (winner.result.done === true) return;
    const line = winner.result.value;
    pendingLine = iterator.next();
    yield { kind: "line", line };
  }
}
