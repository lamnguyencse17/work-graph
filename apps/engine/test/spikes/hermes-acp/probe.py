#!/usr/bin/env python3
"""Probe the Hermes ACP stdio surface.

This is a spike harness, not production code. Without --prompt it performs the
handshake, creates a session, lists sessions, and verifies that unknown session
ids fail closed. With --prompt it additionally runs one live turn and records
every session/update notification, the terminal reply, persistence, resume, and
- with --cancel-after - an interrupted turn.

Run from the repository root:

    python3 apps/engine/test/spikes/hermes-acp/probe.py --hermes-home /path/to/isolated/home \
        --prompt "Reply with the single word READY and nothing else." --resume-check

Keep the Hermes home isolated: the ACP adapter starts a host gateway, and a
real home can attach to the user's running gateway. The probe sets
HERMES_GATEWAY_LOCK_DIR and XDG_STATE_HOME under the chosen home so it does not
collide with the normal host gateway.
"""

from __future__ import annotations

import argparse
import json
import os
import select
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def send(proc: subprocess.Popen, next_id: list[int], method: str, params: dict | None = None, notification: bool = False):
    message = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        message["params"] = params
    if not notification:
        next_id[0] += 1
        message["id"] = next_id[0]
    proc.stdin.write(json.dumps(message) + "\n")
    proc.stdin.flush()
    return None if notification else next_id[0]


def respond(proc: subprocess.Popen, request_id, result, error=None):
    message = {"jsonrpc": "2.0", "id": request_id}
    if error is not None:
        message["error"] = error
    else:
        message["result"] = result
    proc.stdin.write(json.dumps(message) + "\n")
    proc.stdin.flush()


def read_reply(proc: subprocess.Popen, want_id: int, timeout: float):
    deadline = time.time() + timeout
    while time.time() < deadline:
        ready, _, _ = select.select([proc.stdout], [], [], max(0.1, deadline - time.time()))
        if not ready:
            continue
        line = proc.stdout.readline()
        if line == "":
            return {"error": "stdout closed"}
        line = line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            print(f"non-json stdout: {line[:300]}", file=sys.stderr)
            continue
        if payload.get("id") == want_id:
            return payload
    return {"error": "timeout", "id": want_id}


def summarize_update(update: dict) -> dict:
    kind = update.get("sessionUpdate")
    summary: dict = {"kind": kind}
    content = update.get("content") or {}
    if isinstance(content, dict) and content.get("text") is not None:
        summary["text"] = content["text"]
    for key in ("title", "status", "toolCallId", "entries", "availableCommands", "currentModeId"):
        if key in update:
            summary[key] = update[key]
    if "_meta" in update:
        summary["meta"] = update["_meta"]
    return summary


def run_turn(
    proc: subprocess.Popen,
    next_id: list[int],
    session_id: str,
    text: str,
    timeout: float,
    cancel_after: float | None = None,
):
    """Send one session/prompt and collect what the agent streams back."""
    updates: list[dict] = []
    permission_requests: list[dict] = []
    unhandled: list[str] = []
    request_id = send(
        proc,
        next_id,
        "session/prompt",
        {"sessionId": session_id, "prompt": [{"type": "text", "text": text}]},
    )
    started = time.time()
    cancelled_at = None
    deadline = started + timeout
    while time.time() < deadline:
        if cancel_after is not None and cancelled_at is None and time.time() - started >= cancel_after:
            send(proc, next_id, "session/cancel", {"sessionId": session_id}, notification=True)
            cancelled_at = round(time.time() - started, 2)
        ready, _, _ = select.select([proc.stdout], [], [], 0.2)
        if not ready:
            continue
        line = proc.stdout.readline()
        if line == "":
            return {
                "error": "stdout closed",
                "updates": updates,
                "permission_requests": permission_requests,
                "elapsed": round(time.time() - started, 2),
            }
        line = line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            print(f"non-json stdout: {line[:300]}", file=sys.stderr)
            continue
        if payload.get("id") == request_id:
            kinds: dict[str, int] = {}
            for item in updates:
                kinds[item["kind"]] = kinds.get(item["kind"], 0) + 1
            text_out = "".join(item.get("text") or "" for item in updates if item["kind"] == "agent_message_chunk")
            return {
                "reply": payload,
                "elapsed": round(time.time() - started, 2),
                "cancelled_at": cancelled_at,
                "update_kinds": kinds,
                "agent_text": text_out[:2000],
                "updates": updates,
                "permission_requests": permission_requests,
                "unhandled_requests": unhandled,
            }
        method = payload.get("method")
        if method == "session/update":
            updates.append(summarize_update((payload.get("params") or {}).get("update") or {}))
        elif method == "session/request_permission":
            params = payload.get("params") or {}
            options = params.get("options") or []
            permission_requests.append(
                {
                    "toolCall": (params.get("toolCall") or {}).get("title"),
                    "option_kinds": [option.get("kind") for option in options],
                }
            )
            # Answer safely: never approve a tool from a probe.
            chosen = next((option for option in options if str(option.get("kind", "")).startswith("reject")), None)
            if chosen is not None:
                respond(
                    proc,
                    payload.get("id"),
                    {"outcome": {"outcome": "selected", "optionId": chosen.get("optionId")}},
                )
            else:
                respond(proc, payload.get("id"), {"outcome": {"outcome": "cancelled"}})
        elif payload.get("id") is not None and method is not None:
            unhandled.append(str(method))
            respond(proc, payload.get("id"), None, error={"code": -32601, "message": "probe does not implement this method"})
    return {
        "error": "timeout",
        "updates": updates,
        "permission_requests": permission_requests,
        "elapsed": round(time.time() - started, 2),
    }


def summarize_session_new(result: dict) -> dict:
    return {
        "sessionId": result.get("sessionId"),
        "models": {
            "count": len((result.get("models") or {}).get("availableModels") or []),
            "current": (result.get("models") or {}).get("currentModelId"),
        },
        "modes": {
            "ids": [mode.get("id") for mode in (result.get("modes") or {}).get("availableModes") or []],
            "current": (result.get("modes") or {}).get("currentModeId"),
        },
        "configOptions": [option.get("id") for option in result.get("configOptions") or []],
        "provenance": ((result.get("_meta") or {}).get("hermes") or {}).get("sessionProvenance"),
    }


def gateway_processes(hermes_home: Path) -> list[str]:
    """Find the daemonized gateway the ACP adapter starts for this home.

    The child receives the lock dir through the environment, not argv, so
    matching the lock dir finds nothing. The gateway's own stdout redirect
    carries `<home>/logs/gateway-stdio.log` in argv, which is unique per home.
    """
    marker = str(hermes_home / "logs" / "gateway-stdio.log")
    try:
        output = subprocess.run(
            ["ps", "-axo", "pid=,ppid=,command="],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    own = os.getpid()
    parent = os.getppid()
    found: list[str] = []
    for line in output.splitlines():
        parts = line.split(None, 2)
        if len(parts) < 3:
            continue
        pid, ppid, command = parts
        if pid == str(own) or ppid == str(own) or pid == str(parent):
            continue
        if marker in command:
            found.append(line.strip()[:300])
    return found


def stop_gateways(hermes_home: Path) -> dict:
    """Stop the per-home gateway, but only when this run owns the home.

    With a connected home the gateway belongs to the operator: the probe
    attaches to it and must never terminate it.
    """
    before = gateway_processes(hermes_home)
    stopped: list[int] = []
    for entry in before:
        try:
            pid = int(entry.split()[0])
        except ValueError:
            continue
        try:
            os.kill(pid, 15)
            stopped.append(pid)
        except OSError:
            continue
    if stopped:
        time.sleep(1.5)
    return {
        "stopped": stopped,
        "remaining": gateway_processes(hermes_home),
        "basis": "gateway-stdio.log path under the home",
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--hermes-home", help="isolated Hermes home; default: a temp dir")
    parser.add_argument("--keep", action="store_true", help="keep the temp home and cwd")
    parser.add_argument("--timeout", type=float, default=120.0)
    parser.add_argument("--prompt", help="run one live turn with this text")
    parser.add_argument("--resume-check", action="store_true", help="reload the persisted session after the turn")
    parser.add_argument("--cancel-after", type=float, help="run a second turn and cancel it after N seconds")
    parser.add_argument("--cancel-prompt", default="Count slowly from 1 to 100, one number per line.")
    parser.add_argument(
        "--gateway-lock-dir",
        help="gateway lock dir; default <home>/gateway-locks. Point this at a scratch path when the home is the real one.",
    )
    parser.add_argument(
        "--state-home",
        help="XDG_STATE_HOME override; default <home>/state",
    )
    args = parser.parse_args()

    if args.hermes_home:
        hermes_home = Path(args.hermes_home).expanduser().resolve()
        # Ownership is decided by whether the home already held state, not by
        # whether a path was supplied: a fresh directory is disposable, a
        # populated one shares the operator's gateway.
        home_was_empty = not hermes_home.exists() or not any(
            hermes_home.iterdir()
        )
        hermes_home.mkdir(parents=True, exist_ok=True)
        owns_home = False
    else:
        hermes_home = Path(tempfile.mkdtemp(prefix="hermes-acp-probe-home-"))
        home_was_empty = True
        owns_home = True

    cwd = Path(tempfile.mkdtemp(prefix="hermes-acp-probe-cwd-"))
    env = dict(os.environ)
    env["HERMES_HOME"] = str(hermes_home)
    lock_dir = Path(args.gateway_lock_dir).expanduser().resolve() if args.gateway_lock_dir else hermes_home / "gateway-locks"
    state_home = Path(args.state_home).expanduser().resolve() if args.state_home else hermes_home / "state"
    lock_dir.mkdir(parents=True, exist_ok=True)
    state_home.mkdir(parents=True, exist_ok=True)
    env["HERMES_GATEWAY_LOCK_DIR"] = str(lock_dir)
    env["XDG_STATE_HOME"] = str(state_home)
    for key in ("LOCAL_TOKEN", "WORK_GRAPH_LOCAL_TOKEN", "WORK_GRAPH_HERMES_ENABLED"):
        env.pop(key, None)

    proc = subprocess.Popen(
        ["hermes", "acp"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        env=env,
        cwd=cwd,
    )
    next_id = [0]
    report: dict = {"hermes_home": str(hermes_home), "cwd": str(cwd), "mode": "prompt" if args.prompt else "handshake"}

    try:
        init_id = send(
            proc,
            next_id,
            "initialize",
            {
                "protocolVersion": 1,
                "clientCapabilities": {"fs": {"readTextFile": True, "writeTextFile": True}},
                "clientInfo": {"name": "work-graph-acp-probe", "title": "Work Graph ACP probe", "version": "0.0.0"},
            },
        )
        init = read_reply(proc, init_id, args.timeout)
        report["initialize"] = init

        new_id = send(proc, next_id, "session/new", {"cwd": str(cwd), "mcpServers": []})
        new = read_reply(proc, new_id, args.timeout)
        report["session_new"] = new
        session_id = (new.get("result") or {}).get("sessionId")
        if session_id:
            report["session_summary"] = summarize_session_new(new["result"])

        list_id = send(proc, next_id, "session/list", {"cwd": str(cwd)})
        listing = read_reply(proc, list_id, args.timeout)
        report["session_list"] = listing

        if session_id:
            for label, method in (("load_unknown", "session/load"), ("resume_unknown", "session/resume")):
                request_id = send(
                    proc, next_id, method, {"cwd": str(cwd), "sessionId": "does-not-exist", "mcpServers": []}
                )
                report[label] = read_reply(proc, request_id, args.timeout)

        if session_id and args.prompt:
            report["turn"] = run_turn(proc, next_id, session_id, args.prompt, args.timeout)

            list_after_id = send(proc, next_id, "session/list", {"cwd": str(cwd)})
            report["session_list_after"] = read_reply(proc, list_after_id, args.timeout)

            if args.resume_check:
                load_id = send(proc, next_id, "session/load", {"cwd": str(cwd), "sessionId": session_id, "mcpServers": []})
                loaded = read_reply(proc, load_id, args.timeout)
                result = loaded.get("result") or {}
                report["resume_self"] = {
                    "ok": "error" not in loaded,
                    "error": loaded.get("error"),
                    "sessionId": result.get("sessionId"),
                    "models": (result.get("models") or {}).get("currentModelId"),
                    "provenance": ((result.get("_meta") or {}).get("hermes") or {}).get("sessionProvenance"),
                }

            if args.cancel_after is not None:
                report["cancel_turn"] = run_turn(
                    proc,
                    next_id,
                    session_id,
                    args.cancel_prompt,
                    max(args.timeout, args.cancel_after + 60),
                    cancel_after=args.cancel_after,
                )

        if session_id:
            send(proc, next_id, "session/cancel", {"sessionId": session_id}, notification=True)
            report["cancel"] = "notification sent"
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=10)
        time.sleep(1.0)
        stderr = proc.stderr.read() if proc.stderr else ""
        report["stderr_tail"] = "\n".join(stderr.splitlines()[-30:])
        if home_was_empty:
            report["gateway"] = stop_gateways(hermes_home)
            report["orphans"] = report["gateway"]["remaining"]
        else:
            # A populated home shares the operator's gateway; report it and
            # leave it running.
            report["gateway"] = {
                "stopped": [],
                "remaining": gateway_processes(hermes_home),
                "basis": "populated home: a gateway is shared with the operator and is never stopped",
            }
            report["orphans"] = []
        if owns_home and not args.keep:
            shutil.rmtree(hermes_home, ignore_errors=True)
        shutil.rmtree(cwd, ignore_errors=True)

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())