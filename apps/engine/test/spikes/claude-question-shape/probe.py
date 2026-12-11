#!/usr/bin/env python3
"""Spike: what answer shape does Claude Code accept for `AskUserQuestion`?

The adapter keeps `question_prompts` false because one fact has no proof here:
the SDK documents answering a question by returning the chosen options inside
`updatedInput`, and no measurement says which field carries them. This probe
asks the CLI a question through the same prompt tool it uses for permissions and
tries one candidate shape per bounded turn.

Each run prints:

  ASK     the exact `tools/call` arguments the CLI sent (tool_name + input)
  ANSWER  the payload this spike returned
  FINAL   the assistant's last text — it must name the chosen option

Run from the repository root, one shape at a time:

    WG_SPIKE_CONFIRM=1 python3 apps/engine/test/spikes/claude-question-shape/probe.py --shape answers-map

Spike harness, not product code. One small turn per shape on claude-haiku.
"""

from __future__ import annotations

import argparse
import json
import secrets
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODEL = "claude-haiku-4-5-20251001"
CHOICE = "red"
PROMPTS = {
    "one": (
        "Ask me one question with the AskUserQuestion tool: which build code should "
        "the note use? Offer two options of your own choosing. Wait for my answer, "
        "then reply with the answer you received, exactly as you received it."
    ),
    # Two questions in one call: the contract carries the answers as a map, so
    # whether the CLI sends them together and wants both answered is the fact.
    "two": (
        "Ask me two questions in a single AskUserQuestion call: which colour "
        "should the note use (options 'red' and 'green'), and which size should "
        "it be (options 'small' and 'large'). Wait for both answers, then reply "
        "with only the two options I chose."
    ),
}
PROMPT = PROMPTS["one"]


def mcp_config(workdir: Path, log_path: Path, shape: str) -> Path:
    config = {
        "mcpServers": {
            "wg-question": {
                "command": "node",
                "args": [str(HERE / "mcp-server.mjs")],
                "env": {
                    "WG_SPIKE_LOG": str(log_path),
                    "WG_SPIKE_ANSWER": shape,
                    "WG_SPIKE_CHOICE": CHOICE,
                },
            }
        }
    }
    path = workdir / "mcp.json"
    path.write_text(json.dumps(config))
    return path


def argv_for(workdir: Path, log_path: Path, shape: str) -> list[str]:
    return [
        "claude",
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        # 2.1.334 refuses stream-json in print mode without it.
        "--verbose",
        "--include-partial-messages",
        "--model",
        MODEL,
        "--max-turns",
        "3",
        "--permission-mode",
        "manual",
        "--permission-prompts",
        "host",
        "--permission-prompt-tool",
        "mcp__wg-question__ask_permission",
        "--mcp-config",
        str(mcp_config(workdir, log_path, shape)),
        "--strict-mcp-config",
        "--allowedTools",
        "Read",
        "--disallowedTools",
        "Bash,Edit,Write,WebFetch,WebSearch,Task",
    ]


def run_shape(shape: str, root: Path, timeout: float) -> dict:
    workdir = root / shape
    workdir.mkdir(parents=True, exist_ok=True)
    log_path = workdir / "mcp.jsonl"
    stream_path = workdir / "stream.jsonl"
    stderr_path = workdir / "stderr.txt"

    started = time.time()
    with stream_path.open("wb") as out, stderr_path.open("wb") as err:
        child = subprocess.Popen(
            argv_for(workdir, log_path, shape),
            cwd=workdir,
            stdin=subprocess.PIPE,
            stdout=out,
            stderr=err,
        )
        assert child.stdin is not None
        child.stdin.write(
            (
                json.dumps(
                    {
                        "type": "user",
                        "message": {"role": "user", "content": [{"type": "text", "text": PROMPT}]},
                    }
                )
                + "\n"
            ).encode()
        )
        child.stdin.flush()
        # The adapter holds stdin open on purpose, so the turn's end is the
        # result record, not EOF; closing ours is what lets the process exit.
        child.stdin.close()
        try:
            exit_code = child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            child.kill()
            exit_code = -1

    duration = round(time.time() - started, 1)
    texts: list[str] = []
    tool_calls: list[dict] = []
    for line in stream_path.read_text(errors="replace").splitlines():
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if record.get("type") == "assistant":
            for block in record.get("message", {}).get("content", []):
                if block.get("type") == "text":
                    texts.append(block.get("text", ""))
                if block.get("type") == "tool_use":
                    tool_calls.append(
                        {"name": block.get("name"), "input": block.get("input")}
                    )
    ask = None
    for line in (log_path.read_text(errors="replace").splitlines() if log_path.exists() else []):
        record = json.loads(line)
        if record.get("method") == "tools/call":
            ask = record.get("params", {}).get("arguments")
    return {
        "shape": shape,
        "exit": exit_code,
        "seconds": duration,
        "ask": ask,
        "tool_calls": tool_calls,
        "final": (texts[-1] if texts else "").strip(),
        "stderr": stderr_path.read_text(errors="replace")[-400:],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--shape",
        default="answers-map",
        choices=[
            "answers-map",
            "answers-header",
            "answers-array",
            "selected",
            "plain-text",
        ],
    )
    parser.add_argument("--case", default="one", choices=["one", "two"])
    parser.add_argument("--timeout", type=float, default=180.0)
    args = parser.parse_args()

    if os.environ.get("WG_SPIKE_CONFIRM") != "1":
        print("Refusing to spend a turn without WG_SPIKE_CONFIRM=1.")
        return 2
    if shutil.which("claude") is None:
        print("The claude binary is not on PATH.")
        return 2

    run_shape.__globals__["PROMPT"] = PROMPTS[args.case]
    # The proof is a token the prompt never contains: only an answer that really
    # travelled can put it in the model's reply. A label it was shown cannot.
    token = f"wg-{secrets.token_hex(3)}"
    run_shape.__globals__["CHOICE"] = token
    root = Path(tempfile.mkdtemp(prefix="wg-question-shape-"))
    try:
        result = run_shape(f"{args.shape}-{args.case}", root, args.timeout)
        print(f"ASK: {json.dumps(result['ask'])}")
        print(f"FINAL: {result['final']!r}")
        print(f"TOOL CALLS: {json.dumps(result['tool_calls'])}")
        print(f"exit={result['exit']} in {result['seconds']}s")
        if token not in result["final"]:
            print(f"NO MATCH: the token {token!r} never reached the model.")
            print(f"stderr: {result['stderr']}")
            return 1
        print(f"MATCH: the token {token!r} reached the model.")
        return 0
    finally:
        print(f"workspace: {root}")


if __name__ == "__main__":
    sys.exit(main())