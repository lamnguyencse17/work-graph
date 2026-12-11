#!/usr/bin/env python3
"""Probe Claude Code's stream-json surface with one bounded live turn.

This is a spike harness, not production code. It runs `claude -p` with
`--output-format stream-json` inside a scratch workspace, records every wire
record, then resumes the same session by id and records whether the session id
survives the resume.

Run from the repository root:

    python3 apps/engine/test/spikes/claude-stream-json/probe.py \
        --workspace /path/to/scratch/workspace --prompt "List the files here."

The workspace must be disposable: the probe writes one README.md fixture and
removes it again unless --keep is passed. Nothing else is created.
"""

from __future__ import annotations

import argparse
import json
import os
import select
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

FIXTURE = "# Claude stream-json probe fixture\n\nThe probe token is PROBE-TOKEN-4417.\n"


def run_claude(workspace: Path, prompt: str, extra: list[str], timeout: float) -> dict:
    argv = [
        "claude",
        "-p",
        prompt,
        "--output-format",
        "stream-json",
        "--verbose",
        *extra,
    ]
    started = time.time()
    proc = subprocess.Popen(
        argv,
        cwd=workspace,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
        code = proc.returncode
    except subprocess.TimeoutExpired:
        # Kill the whole group: the provider spawns MCP servers and hooks that
        # outlive a direct-child kill.
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except OSError:
            proc.kill()
        stdout, stderr = proc.communicate()
        code = "timeout"
    records = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            records.append({"unparsed": line[:300]})
    return {
        "argv": argv,
        "pid": proc.pid,
        "exit_code": code,
        "elapsed": round(time.time() - started, 2),
        "records": records,
        "stderr_tail": "\n".join(stderr.splitlines()[-20:]),
    }


def run_midrun(workspace: Path, first_text: str, followup: str, wait_s: float, timeout: float, post_wait: float = 20.0) -> dict:
    """Send a second user message while the first turn is still running."""
    argv = [
        "claude",
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--max-turns",
        "4",
    ]
    proc = subprocess.Popen(
        argv,
        cwd=workspace,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        start_new_session=True,
    )

    def send_user(text: str) -> None:
        proc.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}}) + "\n")
        proc.stdin.flush()

    send_user(first_text)
    started = time.time()
    sent_at = None
    records: list[dict] = []
    first_result_at = None
    second_result_at = None
    try:
        while time.time() - started < timeout:
            if sent_at is None and time.time() - started >= wait_s:
                send_user(followup)
                sent_at = round(time.time() - started, 2)
            ready, _, _ = select.select([proc.stdout], [], [], 0.2)
            if not ready:
                if (
                    first_result_at is not None
                    and time.time() - started - first_result_at >= post_wait
                ):
                    break
                continue
            line = proc.stdout.readline()
            if line == "":
                break
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            records.append(record)
            if record.get("type") == "result":
                if first_result_at is None:
                    first_result_at = round(time.time() - started, 2)
                    if post_wait <= 0:
                        break
                else:
                    second_result_at = round(time.time() - started, 2)
                    break
    finally:
        try:
            proc.stdin.close()
        except (OSError, ValueError):
            pass
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except OSError:
                proc.kill()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                pass
        stderr = proc.stderr.read() if proc.stderr else ""

    return {
        "argv": argv,
        "pid": proc.pid,
        "followup_sent_at": sent_at,
        "elapsed": round(time.time() - started, 2),
        "first_result_at": first_result_at,
        "second_result_at": second_result_at,
        "second_turn_started": second_result_at is not None,
        "summary": summarize(records),
        "records": records,
        "stderr_tail": "\n".join(stderr.splitlines()[-15:]),
    }


def run_interrupt(workspace: Path, text: str, wait_s: float, timeout: float) -> dict:
    """Send a control-request interrupt while a turn is running."""
    argv = [
        "claude",
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--max-turns",
        "4",
    ]
    proc = subprocess.Popen(
        argv,
        cwd=workspace,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        start_new_session=True,
    )

    def send(payload: dict) -> None:
        proc.stdin.write(json.dumps(payload) + "\n")
        proc.stdin.flush()

    send({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}})
    started = time.time()
    interrupted_at = None
    records: list[dict] = []
    control_responses: list[dict] = []
    try:
        while time.time() - started < timeout:
            if interrupted_at is None and time.time() - started >= wait_s:
                send({"type": "control_request", "request_id": "probe-int-1", "request": {"subtype": "interrupt"}})
                interrupted_at = round(time.time() - started, 2)
            ready, _, _ = select.select([proc.stdout], [], [], 0.2)
            if not ready:
                continue
            line = proc.stdout.readline()
            if line == "":
                break
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if record.get("type") == "control_response":
                control_responses.append(record)
                continue
            records.append(record)
            if record.get("type") == "result":
                break
    finally:
        try:
            proc.stdin.close()
        except (OSError, ValueError):
            pass
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except OSError:
                proc.kill()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                pass
        stderr = proc.stderr.read() if proc.stderr else ""

    last = records[-1] if records else {}
    return {
        "argv": argv,
        "pid": proc.pid,
        "interrupted_at": interrupted_at,
        "elapsed": round(time.time() - started, 2),
        "control_responses": control_responses,
        "summary": summarize(records),
        "last_record_type": last.get("type"),
        "last_subtype": last.get("subtype"),
        "last_terminal_reason": last.get("terminal_reason"),
        "stderr_tail": "\n".join(stderr.splitlines()[-15:]),
    }


def summarize(records: list[dict]) -> dict:
    types: dict[str, int] = {}
    session_ids: set[str] = set()
    assistant_blocks: list[str] = []
    usage: dict | None = None
    cost: float | None = None
    result_subtype: str | None = None
    is_error: bool | None = None
    tools: list[str] = []
    permission_records: list[dict] = []
    partials = 0
    init: dict | None = None
    model_usage: dict | None = None
    permission_denials: list = []
    num_turns = None
    duration_ms = None
    for record in records:
        kind = record.get("type") or "unparsed"
        types[kind] = types.get(kind, 0) + 1
        if record.get("session_id"):
            session_ids.add(record["session_id"])
        if kind == "assistant":
            for block in (record.get("message") or {}).get("content") or []:
                if isinstance(block, dict):
                    if block.get("type") == "text":
                        assistant_blocks.append(block.get("text") or "")
                    elif block.get("type") == "tool_use":
                        tools.append(block.get("name") or "?")
            usage = (record.get("message") or {}).get("usage") or usage
        if kind == "system" and record.get("subtype") == "init":
            tools = record.get("tools") or tools
            init = {
                "model": record.get("model"),
                "permissionMode": record.get("permissionMode"),
                "tool_count": len(record.get("tools") or []),
                "mcp_servers": len(record.get("mcp_servers") or []),
                "apiKeySource": record.get("apiKeySource"),
                "capabilities": record.get("capabilities"),
            }
        if kind == "stream_event":
            event = record.get("event") or {}
            if event.get("type") == "content_block_delta":
                partials += 1
            elif event.get("type") == "message_delta" and event.get("usage"):
                usage = event["usage"]
        if kind == "user":
            content = (record.get("message") or {}).get("content")
            if isinstance(content, list):
                for block in content:
                    if isinstance(block, dict) and block.get("type") == "tool_result":
                        permission_records.append({"tool_result_is_error": block.get("is_error")})
        if kind == "result":
            result_subtype = record.get("subtype")
            is_error = record.get("is_error")
            cost = record.get("total_cost_usd")
            usage = record.get("usage") or usage
            model_usage = record.get("modelUsage") or model_usage
            permission_denials = record.get("permission_denials") or permission_denials
            num_turns = record.get("num_turns")
            duration_ms = record.get("duration_ms")
    return {
        "record_types": types,
        "session_ids": sorted(session_ids),
        "init": init,
        "assistant_text": "".join(assistant_blocks)[:1500],
        "tool_uses": tools[:20],
        "usage": usage,
        "model_usage": model_usage,
        "total_cost_usd": cost,
        "result_subtype": result_subtype,
        "is_error": is_error,
        "num_turns": num_turns,
        "duration_ms": duration_ms,
        "permission_denials": permission_denials,
        "partial_events": partials,
        "tool_results": permission_records,
    }


def peer_processes(roots: list[int]) -> dict:
    """Report descendants of the processes the probe launched.

    argv matching alone is not evidence: a provider's own children carry the
    workspace only as a working directory, so an empty argv match reads as
    'clean' while grandchildren are still alive.
    """
    try:
        output = subprocess.run(
            ["ps", "-axo", "pid=,ppid=,command="],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return {"basis": "ps unavailable", "descendants": [], "argv_matches": []}
    table: list[tuple[int, int, str]] = []
    for line in output.splitlines():
        parts = line.split(None, 2)
        if len(parts) < 3:
            continue
        try:
            table.append((int(parts[0]), int(parts[1]), parts[2]))
        except ValueError:
            continue
    children: set[int] = set()
    frontier = [pid for pid in roots if pid]
    while frontier:
        pid = frontier.pop()
        for cpid, ppid, _command in table:
            if ppid == pid and cpid not in children:
                children.add(cpid)
                frontier.append(cpid)
    by_pid = {pid: command for pid, _ppid, command in table}
    return {
        "basis": "descendant walk from the launched pids",
        "descendants": [
            f"{pid} {by_pid.get(pid, '')[:200]}" for pid in sorted(children)
        ],
        "argv_matches": [],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", required=True, help="disposable scratch workspace")
    parser.add_argument(
        "--prompt",
        default="Read README.md and reply with the probe token and the number of files in this directory. Nothing else.",
    )
    parser.add_argument("--max-turns", default="3")
    parser.add_argument("--permission-mode", default="default")
    parser.add_argument("--timeout", type=float, default=180.0)
    parser.add_argument("--include-partial", action="store_true", help="pass --include-partial-messages")
    parser.add_argument("--midrun", action="store_true", help="stream-json input: send a second user message mid-turn")
    parser.add_argument("--interrupt", action="store_true", help="stream-json input: send an interrupt control request mid-turn")
    parser.add_argument("--interrupt-wait", type=float, default=3.0)
    parser.add_argument("--midrun-wait", type=float, default=4.0)
    parser.add_argument("--midrun-followup", default="Stop counting. Reply with the single word FOLLOWUP-ACK and nothing else.")
    parser.add_argument("--keep", action="store_true")
    parser.add_argument(
        "--delete",
        action="store_true",
        help="allow the probe to remove a pre-existing workspace",
    )
    args = parser.parse_args()

    workspace = Path(args.workspace).expanduser().resolve()
    created_workspace = not workspace.exists()
    if not created_workspace and any(workspace.iterdir()) and not args.delete:
        print(
            f"refusing to touch a non-empty workspace: {workspace}\n"
            "pass a fresh path, or --delete to allow the probe to manage it",
            file=sys.stderr,
        )
        return 2
    workspace.mkdir(parents=True, exist_ok=True)
    (workspace / "README.md").write_text(FIXTURE)

    report: dict = {"workspace": str(workspace), "fixture_written": True}
    try:
        if args.interrupt:
            report["interrupt"] = run_interrupt(
                workspace,
                "Count slowly from 1 to 400, one number per line, with no commentary.",
                args.interrupt_wait,
                args.timeout,
            )
            report["orphans"] = peer_processes([report["interrupt"].get("pid")])
            print(json.dumps(report, indent=2))
            return 0

        if args.midrun:
            report["midrun"] = run_midrun(
                workspace,
                "Count slowly from 1 to 400, one number per line, with no commentary.",
                args.midrun_followup,
                args.midrun_wait,
                args.timeout,
            )
            report["orphans"] = peer_processes([report["midrun"].get("pid")])
            print(json.dumps(report, indent=2))
            return 0

        first = run_claude(
            workspace,
            args.prompt,
            [
                "--max-turns",
                args.max_turns,
                "--permission-mode",
                args.permission_mode,
                *(["--include-partial-messages"] if args.include_partial else []),
            ],
            args.timeout,
        )
        report["turn"] = first
        report["turn_summary"] = summarize(first["records"])

        session_ids = report["turn_summary"]["session_ids"]
        if session_ids:
            session_id = session_ids[0]
            second = run_claude(
                workspace,
                "Reply with the single word RESUMED.",
                ["--resume", session_id, "--max-turns", "1"],
                args.timeout,
            )
            report["resume"] = second
            summary = summarize(second["records"])
            report["resume_summary"] = summary
            report["resume_same_session"] = summary["session_ids"] == [session_id]
    finally:
        launched = [
            report[key]["pid"]
            for key in ("turn", "resume", "midrun", "interrupt")
            if isinstance(report.get(key), dict) and report[key].get("pid")
        ]
        report["orphans"] = peer_processes(launched)
        if not args.keep:
            (workspace / "README.md").unlink(missing_ok=True)
            # Only a directory the probe created (or one the operator explicitly
            # handed over with --delete) is removed.
            if created_workspace or args.delete:
                shutil.rmtree(workspace, ignore_errors=True)

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())