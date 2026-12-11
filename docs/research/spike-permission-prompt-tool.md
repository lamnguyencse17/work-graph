# Spike: the permission-prompt transport in print mode

Measured 2026-12-08 on Claude Code `2.1.339`, model `claude-haiku-4-5-20251001`,
with `apps/engine/test/spikes/claude-dialog-transport/probe.py`.

## The question

The adapter can ingest a `can_use_tool` ask and answer it, but the capability has
stayed false because print mode was measured (2026-12-07, `2.1.334`) to ignore
`--permission-prompts host` and run a withheld command instead of asking
(`docs/adapters/claude.md`, "Verification status"). The open question was whether
any channel exists in print mode that carries the ask to us and takes our answer.

`claude --help` says of `--permission-prompts`:

> `"host"` (the SDK host or `--permission-prompt-tool`) or `"none"`

`--permission-prompt-tool` is not listed in the help text, but the parser accepts
it: `claude --bogus-xyz abc` answers `error: unknown option '--bogus-xyz'`, while
`claude --permission-prompt-tool mcp__nope__nope -p "…"` runs and exits 0. So the
flag exists and takes one value: the name of an MCP tool.

## The probe

Four bounded turns, each in its own scratch workspace, in the configuration the
adapter actually uses — `-p --input-format stream-json --output-format stream-json
--verbose`, the user message written on stdin, stdin held open — with
`--permission-mode manual` and no `--allowedTools` list. The prompt asked the model
to run `echo WG-SPIKE-OK > ran.txt && cat ran.txt` with Bash.

`ran.txt` is the proof, not transcript text: the prompt and the tool input both
contain the marker, so text matching cannot tell "ran" from "asked to run".

| mode       | prompt transport                                 | MCP `tools/call` | `ran.txt` | `permission_denials` |
| ---------- | ------------------------------------------------ | ---------------- | --------- | -------------------- |
| `allow`    | `--permission-prompts host` + prompt tool, allow | 1                | present   | 0                    |
| `deny`     | same transport, deny                             | 1                | absent    | 1                    |
| `none`     | `--permission-prompts none`                      | 0                | absent    | 1                    |
| `baseline` | no prompt tool, mode `manual`                    | 0                | absent    | 1                    |

Each turn exited 0 and settled `subtype: success`; the CLI keeps reading stdin after
the terminal record, so the probe closes the pipe once `type: result` arrives.

### The request we receive

The prompt tool is called exactly like any other MCP tool, with the ask's own
fields:

```json
{
  "tool_name": "Bash",
  "input": {
    "command": "echo WG-SPIKE-OK > ran.txt && cat ran.txt",
    "description": "Write WG-SPIKE-OK to ran.txt and display its contents"
  },
  "tool_use_id": "toolu_017ism7kZB1hLJiVV"
}
```

### The answer that decides it

The tool's text result is the verdict object:

```json
{
  "behavior": "allow",
  "updatedInput": { "command": "echo WG-SPIKE-OK > ran.txt && cat ran.txt" }
}
```

or

```json
{ "behavior": "deny", "message": "The spike operator refused this call." }
```

Allow ran the command (`ran.txt` contained `WG-SPIKE-OK`, the tool result was
`WG-SPIKE-OK`); deny did not run it, the tool result was
`The spike operator refused this call.` with `is_error: true`, and the terminal
record listed the call in `permission_denials`. The verdict is the operator's, not
the model's: the same turn, the same model, and one word apart.

### The channels that do not carry it

- `control_request` never appeared in any run (`control_requests: []` in all four).
  The adapter's existing answer path — a `control_response` keyed on the request
  id — is therefore unreachable in print mode, however correct its shape.
- With no prompt tool registered, a call that needs approval is denied with a
  message rather than run: `Output redirection to '…/ran.txt' needs approval. …
Claude Code asks before a shell command creates, changes or removes files
there.` That is better than the 2026-12-07 observation, where an argv-supplied
  prompt with `--permission-prompts host` ran the command; the two runs differ in
  input mode (argv prompt then, stream-json stdin now) and in version
  (`2.1.334` then, `2.1.339` now), so this note does not claim which one moved.
- `--permission-prompts none` denies with the CLI's own explanation — "this
  session has no approval surface — nobody can answer a permission prompt here —
  so it was denied automatically" — which is the safe default the adapter relies
  on today.

## What this changes

The transport exists and it is the MCP prompt tool. Consequences for the adapter:

1. **Answering moves to an MCP server we host.** The current `control_response`
   answer path cannot fire; the adapter needs a per-run stdio MCP server that
   receives `tools/call`, turns it into an interaction, waits for the operator's
   verdict, and returns the verdict object as the tool result.
2. **The ask arrives with its own ids.** `tool_use_id` correlates the ask with the
   tool call the transcript already carries, so one interaction per `tool_use_id`
   is enforceable exactly as the engine contract requires.
3. **Registration is part of the grant.** `--mcp-config` plus
   `--strict-mcp-config` (the prompt runs used it, and the `baseline`/`none` runs
   did not — the `init` record showed 90 tools there against 43). A run must not
   inherit the machine's other MCP servers just to gain a prompt tool.
4. **The deny path stays the fallback.** If the answer never arrives, the run must
   deny and settle — the `none` and `baseline` runs show the CLI already behaves
   that way when no transport answers.
5. **Security of the new surface.** The request carries the full tool input, which
   can hold secrets; it must pass `validateNoSecrets` and a size bound before it
   becomes a durable interaction, the server must be stdio-only with no network,
   and the verdict must travel once — the second answer is stale.

## Still unmeasured

- `question_prompts`: `AskUserQuestion` was not exercised; only permission asks
  were. Mapping a text answer into its shape is untouched.
- Whether the prompt tool is consulted for MCP tool calls and for tool calls
  outside the workspace (only Bash inside the workspace was tried).
- The behaviour when the operator answers after the run has settled: the engine's
  continuation path exists, but the CLI's side was never observed.

Total spend: four turns, `total_cost_usd` between `0.0791` and `0.1271`.
