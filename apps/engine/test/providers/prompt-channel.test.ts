import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import {
  ASK_TOOL_QUALIFIED,
  interleavePromptAsks,
  startPromptChannel,
  type PromptChannel,
} from "../../src/providers/claude/prompt-channel";

/**
 * The bridge is the half that lives inside the prompt transport: the CLI spawns
 * it, it speaks MCP on stdio, and it forwards each ask over the socket. These
 * cases run the generated file for real, because a bridge that only looks right
 * is a prompt nobody receives.
 */

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Bridge {
  readonly child: ChildProcessWithoutNullStreams;
  next(): Promise<Record<string, unknown>>;
  send(message: Record<string, unknown>): void;
}

function startBridge(channel: PromptChannel): Bridge {
  const config = JSON.parse(readFileSync(channel.mcpConfigPath, "utf8")) as {
    mcpServers: Record<
      string,
      { command: string; args: string[]; env: Record<string, string> }
    >;
  };
  const server = config.mcpServers["work-graph"];
  if (server === undefined) throw new Error("the config names no server");
  const child = spawn(server.command, server.args, {
    env: { ...process.env, ...server.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const reader = createInterface({ input: child.stdout });
  const queued: Record<string, unknown>[] = [];
  const waiters: Array<(value: Record<string, unknown>) => void> = [];
  reader.on("line", (line) => {
    if (line.trim() === "") return;
    const parsed = JSON.parse(line) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter === undefined) queued.push(parsed);
    else waiter(parsed);
  });
  cleanups.push(() => {
    child.kill();
    channel.close();
  });
  return {
    child,
    next(): Promise<Record<string, unknown>> {
      const ready = queued.shift();
      if (ready !== undefined) return Promise.resolve(ready);
      return new Promise((resolve) => waiters.push(resolve));
    },
    send(message): void {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
  };
}

describe("prompt channel bridge", () => {
  it("takes the MCP handshake and lists the one tool the CLI must call", async () => {
    const channel = await startPromptChannel();
    const bridge = startBridge(channel);

    bridge.send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {} },
    });
    const initialized = await bridge.next();
    expect(initialized.result).toMatchObject({
      serverInfo: { name: "work-graph" },
      capabilities: { tools: {} },
    });

    bridge.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    bridge.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listed = await bridge.next();
    const tools = (listed.result as { tools: Array<{ name: string }> }).tools;
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe("ask_permission");
    expect(ASK_TOOL_QUALIFIED).toBe("mcp__work-graph__ask_permission");
  });

  it("forwards the ask and returns the operator's verdict as the tool result", async () => {
    const channel = await startPromptChannel();
    const bridge = startBridge(channel);

    bridge.send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "ask_permission",
        arguments: {
          tool_name: "Bash",
          input: { command: "ls" },
          tool_use_id: "toolu_bridge",
        },
      },
    });

    const ask = await channel.nextAsk();
    expect(ask).toMatchObject({
      id: "toolu_bridge",
      toolName: "Bash",
      input: { command: "ls" },
    });

    expect(
      channel.answer(ask.id, {
        behavior: "allow",
        updatedInput: { command: "ls" },
      }),
    ).toBe(true);

    const answered = await bridge.next();
    const content = (answered.result as { content: Array<{ text: string }> })
      .content;
    expect(JSON.parse(content[0]?.text ?? "null")).toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
    });
    // A second answer has nothing to reach: the ask was settled once.
    expect(channel.answer(ask.id, { behavior: "deny", message: "again" })).toBe(
      false,
    );
  });

  it("denies an ask nobody answers when the channel closes", async () => {
    const channel = await startPromptChannel();
    const bridge = startBridge(channel);

    bridge.send({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "ask_permission",
        arguments: {
          tool_name: "Bash",
          input: { command: "pwd" },
          tool_use_id: "toolu_held",
        },
      },
    });
    await channel.nextAsk();
    channel.close();

    const answered = await bridge.next();
    const content = (answered.result as { content: Array<{ text: string }> })
      .content;
    expect(JSON.parse(content[0]?.text ?? "null")).toMatchObject({
      behavior: "deny",
    });
  });
});

describe("the ask socket", () => {
  it("bounds the inbound line by bytes, not by characters", async () => {
    // The bound is about memory, and a character is not a byte: 40,000 accented
    // letters are 40,000 UTF-16 units and 80,000 UTF-8 bytes, so a length check
    // counts half of what the buffer will grow to and a multibyte writer gets a
    // free doubling of the limit.
    const channel = await startPromptChannel();
    cleanups.push(() => channel.close());
    const config = JSON.parse(readFileSync(channel.mcpConfigPath, "utf8")) as {
      mcpServers: Record<string, { env: Record<string, string> }>;
    };
    const socketPath = config.mcpServers["work-graph"]?.env.WG_PROMPT_SOCKET;
    if (socketPath === undefined)
      throw new Error("no socket path in the config");

    const socket = connect(socketPath);
    cleanups.push(() => socket.destroy());
    socket.on("error", () => {});
    await new Promise<void>((resolve) =>
      socket.once("connect", () => resolve()),
    );
    const closed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );

    socket.write("é".repeat(40_000));

    const outcome = await Promise.race([
      closed.then(() => "closed" as const),
      new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), 2_000),
      ),
    ]);
    expect(outcome).toBe("closed");
  });

  it("stops reading a line that runs past the ask bound", async () => {
    // One ask is bounded at 64 KiB. A writer that never sends a newline would
    // otherwise be buffered whole, so a bug in the bridge — the process on the
    // other end of this socket — becomes this process's memory.
    const channel = await startPromptChannel();
    cleanups.push(() => channel.close());
    const config = JSON.parse(readFileSync(channel.mcpConfigPath, "utf8")) as {
      mcpServers: Record<string, { env: Record<string, string> }>;
    };
    const socketPath = config.mcpServers["work-graph"]?.env.WG_PROMPT_SOCKET;
    if (socketPath === undefined)
      throw new Error("no socket path in the config");

    const socket = connect(socketPath);
    cleanups.push(() => socket.destroy());
    // The server hangs up on a writer that runs past the bound, so this side's
    // pending write fails: EPIPE here is the expected outcome, not a failure.
    socket.on("error", () => {});
    await new Promise<void>((resolve) =>
      socket.once("connect", () => resolve()),
    );
    const closed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );

    socket.write("x".repeat(128 * 1024));

    const outcome = await Promise.race([
      closed.then(() => "closed" as const),
      new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), 2_000),
      ),
    ]);
    expect(outcome).toBe("closed");

    // The channel still works: one bad writer is not the transport. A fresh
    // connection delivers an ask the way the bridge does.
    const second = connect(socketPath);
    cleanups.push(() => second.destroy());
    second.on("error", () => {});
    await new Promise<void>((resolve) =>
      second.once("connect", () => resolve()),
    );
    second.write(
      `${JSON.stringify({ id: "toolu_1", toolName: "Bash", input: { command: "ls" } })}\n`,
    );

    await expect(channel.nextAsk()).resolves.toMatchObject({
      id: "toolu_1",
      toolName: "Bash",
    });
  });
});

describe("interleaving the child's lines with asks", () => {
  it("keeps streaming the child's lines after the ask channel closes", async () => {
    // A closed ask channel means no more questions, not no more output. Ending the
    // interleave here drops every remaining stdout line — including the CLI's
    // terminal record, which is the only thing that decides how the run ends. The
    // close has to happen while stdout is still quiet, or the line wins the race
    // by luck and the bug hides.
    const channel = await startPromptChannel();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lines = (async function* () {
      await gate;
      yield '{"type":"assistant"}';
      yield '{"type":"result","subtype":"success"}';
    })();

    const seen: string[] = [];
    const consuming = (async () => {
      for await (const item of interleavePromptAsks(lines, channel)) {
        if (item.kind === "line") seen.push(item.line);
      }
    })();

    channel.close();
    release();
    await consuming;

    expect(seen).toEqual([
      '{"type":"assistant"}',
      '{"type":"result","subtype":"success"}',
    ]);
  });

  it("stops at the end of the child's output even while an ask is outstanding", async () => {
    // The other side of the same race: the child finishing must end the loop, and
    // an ask that never arrives must not hold the generator open.
    const channel = await startPromptChannel();
    const lines = (async function* () {
      yield '{"type":"result","subtype":"success"}';
    })();

    const seen: string[] = [];
    for await (const item of interleavePromptAsks(lines, channel)) {
      if (item.kind === "line") seen.push(item.line);
    }
    channel.close();

    expect(seen).toEqual(['{"type":"result","subtype":"success"}']);
  });
});
