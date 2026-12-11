# Hermes transport: ACP spike vs stream-json

**Date:** 2026-11-30

**Hermes version:** 0.23.4

**Spike:** `apps/engine/test/spikes/hermes-acp/probe.py`

**Scope:** handshake and session metadata only. No `session/prompt` was sent, so no provider/model request ran and no live-turn claim is made.

## Question

Phase 4 shipped a native `hermes chat --oneshot --format stream-json` adapter. Zeron uses ACP for Hermes. Before Phase 5 commits to steering, permission prompts, or richer session UI, determine whether ACP supplies capabilities the current transport cannot.

## What the probe did

The probe spawns `hermes acp` over line-delimited JSON-RPC on stdio. It uses an isolated `HERMES_HOME`, plus isolated `HERMES_GATEWAY_LOCK_DIR` and `XDG_STATE_HOME`, then sends:

1. `initialize` with protocol version 1
2. `session/new` in a temporary working directory
3. `session/list`
4. `session/load` with an unknown id
5. `session/resume` with an unknown id
6. `session/cancel` as a notification

The raw probe output is in `~/.hermes/cache/scratch/hermes-acp-repo-probe.json` for this machine. The repository copy of the probe prints the same report.

## Observed results

### Handshake

`initialize` returned protocol 1 and agent info:

```json
"agentInfo": { "name": "hermes-agent", "version": "0.23.4" },
"agentCapabilities": {
  "loadSession": true,
  "promptCapabilities": { "image": true },
  "sessionCapabilities": { "fork": {}, "list": {}, "resume": {} }
}
```

The `authMethods` array exposes a terminal `hermes --setup` method. There is no inline API-key field.

### Session creation

`session/new` returned a session id plus execution metadata:

```json
"sessionId": "local-567a2feb21c4ee65da4e7a0d950693e963af960c601f097d066fc63fad9fc7ae",
"models": { "count": 18, "current": "anthropic:claude-fable-5-2" },
"modes": { "ids": ["default", "accept_edits", "dont_ask"], "current": "default" },
"configOptions": ["edit_approval_policy", "model", "reasoning_effort"]
```

It also returned Hermes session provenance:

```json
"acpSessionId": "local-567a...",
"currentHermesSessionId": "local-567a...",
"rootHermesSessionId": "local-567a...",
"parentHermesSessionId": null,
"sessionKind": "root",
"compressionDepth": 0
```

This is materially richer than the current stream-json adapter, which discovers a profile and model separately and receives no model catalog, mode list, or config options from the execution transport.

### Session listing

Immediately after `session/new`, with no prompt sent:

```json
"session_list": { "result": { "sessions": [] } }
```

The newly created in-memory session is not listed. `session/list` therefore cannot be used as proof that a new session exists, and it cannot be the only discovery path for resume.

### Unknown ids

Both calls returned JSON-RPC internal errors with `data.details = "not_found"`:

```json
"load_unknown": {
  "error": { "code": -32603, "message": "Internal error", "data": { "details": "not_found" } }
},
"resume_unknown": {
  "error": { "code": -32603, "message": "Internal error", "data": { "details": "not_found" } }
}
```

So the installed 0.23.4 process failed closed for an unknown id in this probe. This is the behavior an adapter can rely on today.

There is a source discrepancy worth recording: the repository source at `~/.hermes/hermes-agent/acp_adapter/server.py:687-696` reads as if `resume_session` creates a fresh session when the id is missing. The installed process did not do that here. The cause is unverified; the observed process behavior is the authoritative result.

### Cancel

`session/cancel` was accepted as a notification with no direct JSON-RPC response. A successful write does not prove a turn was cancelled; cancellation semantics for a live turn remain unverified.

### Startup and isolation

An isolated home with no prior runtime needed dependency preparation, and the first `initialize` exceeded a 15-second probe timeout. That is bootstrap cost, not protocol latency. A warm isolated home answered the handshake immediately.

Using `HERMES_HOME` alone is not enough: the ACP adapter attempted to start a host gateway and collided with the normal gateway serving the default profile. Setting `HERMES_GATEWAY_LOCK_DIR` and `XDG_STATE_HOME` under the isolated home let the probe create its own gateway. The probe must clean up that gateway process by command-line match; terminating the ACP process alone is not sufficient.

## Comparison

| Capability             | stream-json (current)                                   | ACP (observed)                                      |
| ---------------------- | ------------------------------------------------------- | --------------------------------------------------- |
| Transport              | one-shot CLI process per run                            | long-lived JSON-RPC process                         |
| Model list             | discovery via separate `chat --help` and profile config | returned by `session/new`                           |
| Modes / approval       | argv flags, if supported                                | returned as config options and modes                |
| Session id             | `system/init` / `result` record                         | `session/new` response plus provenance              |
| Session list           | none                                                    | method exists; empty for an unprompted new session  |
| Unknown-id load/resume | adapter fails closed                                    | installed process returned `not_found`              |
| Mid-run steering       | not supported; capability `mid_run_input: false`        | protocol surface exists; live behavior unverified   |
| Permission/input loop  | no                                                      | capability surface exists; live behavior unverified |
| Turn completion        | terminal `result` record                                | `session/prompt` response; unverified               |
| Cost                   | process per run, no daemon                              | gateway/daemon lifecycle and per-session state      |

## Recommendation

Keep `stream-json` as the default transport. Do not switch the Hermes adapter from this spike.

Add an ACP transport behind the Phase 5 provider capability manifest only if a separately authorized live-turn spike proves:

1. a prompt produces a deterministic terminal result;
2. session list/resume works after a real persisted turn;
3. steering or input prompts reach the running turn;
4. cancel stops the turn and leaves no orphan process;
5. the gateway lifecycle can be owned and cleaned up by the engine.

Until then, ACP is a better metadata/session control surface but not yet a proven execution transport.

## Reproduce

```sh
python3 apps/engine/test/spikes/hermes-acp/probe.py \
  --hermes-home /path/to/isolated/hermes-home
```

See `apps/engine/test/spikes/hermes-acp/README.md` for isolation and cleanup.

## Live gate, 2026-11-30

Operator-authorized run against Hermes `0.23.4` on this machine, isolated home under the scratch directory, probe extended with `--prompt`, `--resume-check`, and `--cancel-after` (it now records every `session/update` kind, the terminal reply, persistence, resume, permission requests, and surviving processes).

Observed with a live `session/prompt`:

- **Streaming path works.** The prompt turn returned in 3.24 s and produced one `agent_message_chunk` whose text was the adapter's own provider notice: "Hermes is not connected to any AI provider yet. Run `hermes model` to pick one, type `/login` in chat, or add a key with `hermes auth add <provider>`."
- **Admission fails without a credential.** The turn's reply was JSON-RPC error `-32603` with `data.details: "admitted_turn_failed"`, before any model call. A fresh isolated home therefore proves the transport and the notification shapes, not a model turn. `session/new` still advertised 18 models, `default`/`accept_edits`/`dont_ask` modes, and `edit_approval_policy`/`model`/`reasoning_effort` config options, so metadata is served independently of credentials.
- **Resume works on a persisted session.** `session/load` with the real session id returned the same session with its provenance after the failed turn, so exact-id resume is available even for a turn that never reached a provider.
- **Interrupt remains unproven live.** The cancel turn settled immediately on the same admission error; no in-flight turn existed to cancel, so `session/cancel` behaviour and cleanup of a running turn are still unmeasured.
- **The gateway outlives the ACP child.** Each run - handshake-only included - left a daemonized `hermes … gateway run --quiet --idle-exit` supervisor with `ppid 1`, its stdout redirected into `<home>/logs/gateway-stdio.log`, still running after the ACP process was terminated. Two runs produced two such processes. The probe now reports them and excludes its own process tree from the match; an engine that starts ACP must own and stop that supervisor per home.

Consequences for the engine:

1. ACP execution in an isolated home needs a credential seeded by the operator; the engine should not copy a real home's auth into a disposable one.
2. Steering and input/permission prompts cannot be measured until a credential exists, so ACP stays a metadata and session-control surface for now.
3. The gateway supervisor is a lifecycle the engine must own - start it with the home, stop it on shutdown, and never let two homes share a lock directory.

Gate status: transport, metadata, persistence, resume, and the isolated-home admission boundary are verified; turn execution in a fresh home is blocked until a credential exists.

## Connected-home execution, 2026-11-30

Rerun against the real `~/.hermes` with the gateway lock and state directories redirected into a scratch path, so the adapter could not attach to or disturb the running gateway. With the connected home every measured turn completed:

- **Turn.** "Reply with the single word READY" answered `READY` in 6.23 s with `stopReason: "end_turn"` and usage `{cachedReadTokens: 9088, inputTokens: 17706, outputTokens: 4, totalTokens: 26798}`. Notifications: `session_info_update` x2, `config_option_update` x3, `agent_message_chunk` x1, `usage_update` x1.
- **Usage rides on the reply.** The `session/prompt` result itself carries a `usage` object, so usage does not depend on a separate notification arriving.
- **Tool activity is real.** A prompt asking for `printf probe-4417` produced `tool_call` x2 and `tool_call_update` x2, and the agent reported the exact stdout plus an `od -c` byte confirmation.
- **Cancel settles the turn.** `session/cancel` mid-turn yielded `stopReason: "cancelled"` at 6.02 s, the turn settled at 6.29 s, 161 `agent_message_chunk` frames arrived before the stop, and no surviving process matched the lock directory afterwards.
- **No permission request for a shell command.** With `currentModeId: "default"` the Bash call ran without any `session/request_permission`. An adapter must therefore not treat ACP mode `default` as an approval gate; approval has to come from executor policy.
- **There is no steering method.** `session/cancel` was the only mid-run control the protocol offered, so steering must be advertised as unsupported for ACP rather than assumed.

Gate status, connected home: transport, metadata, persistence, exact-id resume, tool activity, usage, and cancellation verified. Steering is unavailable by protocol, permission prompts were never raised, and an isolated home still needs an operator-seeded credential before it can execute.
