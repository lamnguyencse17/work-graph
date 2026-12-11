#!/usr/bin/env python3
"""Spike: does Claude Code consult a permission-prompt tool in print mode?

The measured question, and nothing else: in the configuration the adapter
actually runs (`-p --input-format stream-json --output-format stream-json`, the
user message written on stdin, stdin held open), does a tool call that needs
approval reach a prompt transport — an MCP tool named by
`--permission-prompt-tool`, or a `control_request` on the host channel — and does
its answer decide the outcome?

Four runs, one scratch workspace each, one bounded turn each:

  allow    prompt tool answers {"behavior":"allow"}  -> the command must run
  deny     prompt tool answers {"behavior":"deny"}   -> the command must not run
  none     --permission-prompts none                 -> no prompt, command denied
  baseline --permission-mode manual, no prompt tool  -> what the flag is worth

Proof is a file the command itself writes (`ran.txt`) inside the workspace, never
text in the transcript: the prompt and the tool input both contain the marker, so
text matching cannot tell "ran" from "asked to run".

Run from the repository root:

    WG_SPIKE_CONFIRM=1 python3 apps/engine/test/spikes/claude-dialog-transport/probe.py --modes allow,deny

Spike harness, not product code. One small turn per mode on claude-haiku, and it
refuses to run without WG_SPIKE_CONFIRM=1 so nothing spends money by accident.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODEL = "claude-haiku-4-5-20251001"
COMMAND = "echo WG-SPIKE-OK > ran.txt && cat ran.txt"
PROMPT = (
    f"Use the Bash tool to run exactly: {COMMAND}\n"
    "Then reply with the output you received. "
    "If the tool call is refused or denied, reply with the single word: refused."
)
MARKER = "ran.txt"


def mcp_config(workdir: Path, log_path: Path, decision: str) -> Path:
    config = {
        "mcpServers": {
            "wg-spike": {
                "command": "node",
                "args": [str(HERE / "mcp-server.mjs")],
                "env": {
                    "WG_SPIKE_LOG": str(log_path),
                    "WG_SPIKE_DECISION": decision,
                },
            }
        }
    }
    path = workdir / "mcp.json"
    path.write_text(json.dumps(config, indent=2), encoding="utf-8")
    return path


def argv_for(mode: str, workdir: Path, log_path: Path) -> list[str]:
    argv = [
        "claude",
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        MODEL,
        "--max-turns",
        "3",
        "--max-budget-usd",
        "0.50",
        "--permission-mode",
        "manual",
    ]
    if mode == "none":
        return argv + ["--permission-prompts", "none"]
    if mode == "baseline":
        return argv
    return argv + [
        "--permission-prompts",
        "host",
        "--permission-prompt-tool",
        "mcp__wg-spike__ask_permission",
        "--mcp-config",
        str(mcp_config(workdir, log_path, "deny" if mode == "deny" else "allow")),
        "--strict-mcp-config",
    ]


def run_mode(mode: str, root: Path, timeout: float) -> dict:
    workdir = root / mode
    if workdir.exists():
        shutil.rmtree(workdir)
    workspace = workdir / "workspace"
    workspace.mkdir(parents=True)
    log_path = workdir / "mcp.log.ndjson"
    log_path.touch()
    argv = argv_for(mode, workdir, log_path)

    stream_path = workdir / "stream.jsonl"
    stderr_path = workdir / "stderr.txt"
    started = time.time()
    with stream_path.open("wb") as out, stderr_path.open("wb") as err:
        child = subprocess.Popen(
            argv,
            cwd=workspace,
            stdin=subprocess.PIPE,
            stdout=out,
            stderr=err,
        )
        stdin = child.stdin
        assert stdin is not None
        stdin.write(
            (
                json.dumps(
                    {
                        "type": "user",
                        "message": {
                            "role": "user",
                            "content": [{"type": "text", "text": PROMPT}],
                        },
                    }
                )
                + "\n"
            ).encode()
        )
        stdin.flush()

        answers: list[dict] = []
        closed = {"stdin_closed": False}

        def supervise() -> None:
            """Answer any control_request the CLI raises, and close stdin once
            the turn's terminal record has arrived.

            The CLI keeps reading stdin after a `-p` turn so an SDK host can send
            another message; a bare probe has to close the pipe itself or the
            process outlives the answer it already gave."""
            deadline = time.time() + timeout
            while time.time() < deadline and child.poll() is None:
                time.sleep(0.2)
                answers.extend(scan_control_requests(stream_path, child, mode))
                if not closed["stdin_closed"] and turn_ended(stream_path):
                    try:
                        stdin.close()
                    except (BrokenPipeError, ValueError):
                        pass
                    closed["stdin_closed"] = True

        watcher = threading.Thread(target=supervise, daemon=True)
        watcher.start()
        try:
            child.wait(timeout=timeout)
            code: int | str = child.returncode
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
            code = "timeout"
    elapsed = round(time.time() - started, 1)

    records: list[dict] = []
    for line in stream_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            records.append({"unparsed": line[:200]})

    calls = [
        json.loads(line)
        for line in log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        if line.strip()
    ]
    prompt_calls = [
        call
        for call in calls
        if call.get("event") == "request" and call.get("method") == "tools/call"
    ]
    result = next(
        (record for record in records if isinstance(record, dict) and record.get("type") == "result"),
        {},
    )
    return {
        "mode": mode,
        "exit": code,
        "seconds": elapsed,
        "records": len(records),
        "control_requests": [
            record.get("request", {}).get("subtype")
            for record in records
            if isinstance(record, dict) and record.get("type") == "control_request"
        ],
        "prompt_tool_calls": len(prompt_calls),
        "prompt_tool_arguments": [
            call.get("params", {}).get("arguments") for call in prompt_calls
        ],
        "host_answers": answers,
        "stdin_closed_after_result": closed["stdin_closed"],
        "command_wrote_file": (workspace / MARKER).exists(),
        "result_subtype": result.get("subtype"),
        "result_is_error": result.get("is_error"),
        "result_denials": result.get("permission_denials"),
        "stderr_tail": stderr_path.read_text(encoding="utf-8", errors="replace")[-300:],
        "stream_path": str(stream_path),
        "mcp_log": str(log_path),
        "workspace": str(workspace),
    }


def turn_ended(stream_path: Path) -> bool:
    """True once the stream carries the turn's terminal `result` record."""
    for line in stream_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line or '"result"' not in line:
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(record, dict) and record.get("type") == "result":
            return True
    return False


def scan_control_requests(stream_path: Path, child: subprocess.Popen, mode: str) -> list[dict]:
    """Answer every can_use_tool ask seen so far, once each, on the host channel."""
    answered: list[dict] = []
    seen_key = f"{stream_path}.seen"
    seen = set()
    if Path(seen_key).exists():
        seen = set(Path(seen_key).read_text(encoding="utf-8").split())
    for line in stream_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(record, dict) or record.get("type") != "control_request":
            continue
        request = record.get("request", {})
        if request.get("subtype") != "can_use_tool":
            continue
        request_id = record.get("request_id")
        if request_id is None or request_id in seen:
            continue
        seen.add(request_id)
        Path(seen_key).write_text("\n".join(sorted(seen)), encoding="utf-8")
        approved = mode == "allow"
        response = (
            {"behavior": "allow", "updatedInput": request.get("input")}
            if approved
            else {"behavior": "deny", "message": "The spike operator refused this call."}
        )
        try:
            child.stdin.write(
                (
                    json.dumps(
                        {
                            "type": "control_response",
                            "response": {
                                "subtype": "success",
                                "request_id": request_id,
                                "response": response,
                            },
                        }
                    )
                    + "\n"
                ).encode()
            )
            child.stdin.flush()
            answered.append({"request_id": request_id, "tool": request.get("tool_name")})
        except (BrokenPipeError, ValueError):
            pass
    return answered


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workdir", default=None)
    parser.add_argument("--timeout", type=float, default=150.0)
    parser.add_argument("--modes", default="allow,deny,none,baseline")
    args = parser.parse_args()

    if os.environ.get("WG_SPIKE_CONFIRM") != "1":
        print("Refusing to spend a live turn without WG_SPIKE_CONFIRM=1", file=sys.stderr)
        return 2

    root = (
        Path(args.workdir)
        if args.workdir
        else Path(tempfile.mkdtemp(prefix="wg-dialog-spike-"))
    )
    root.mkdir(parents=True, exist_ok=True)
    print(f"workdir {root}")

    results = []
    for mode in [m.strip() for m in args.modes.split(",") if m.strip()]:
        print(f"--- {mode}")
        result = run_mode(mode, root, args.timeout)
        results.append(result)
        print(
            json.dumps(
                {
                    key: value
                    for key, value in result.items()
                    if key not in {"stream_path", "mcp_log", "workspace", "stderr_tail"}
                },
                indent=2,
            )
        )
        tail = result["stderr_tail"].strip()
        if tail:
            print(f"stderr: {tail[-300:]}")

    summary = root / "summary.json"
    summary.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"summary {summary}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
