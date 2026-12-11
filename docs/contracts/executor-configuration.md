# Executor configuration

Nothing runs until a node resolves to an executor: a platform, a profile, and a model for the
run's role. This contract is what lets a person supply those three without editing SQL, and
what the screen must show when it cannot.

Vocabulary in this repository: a **profile** is a `provider_profiles` row (a platform's
models, role defaults and tool permissions). Resolution walks **node override → stage
default → board default → the profile's role default model**. It never guesses a platform or
a model name.

## Engine API

### `GET /api/provider-profiles`

```json
{
  "profiles": [
    {
      "id": "pp_…",
      "platform": "hermes",
      "name": "Local Hermes",
      "models": ["gpt-5.4-mini"],
      "capabilities": {},
      "role_defaults": {
        "worker": "gpt-5.4-mini",
        "orchestrator": null,
        "reviewer": null
      }
    }
  ]
}
```

`role_defaults` is added by this contract so a screen can show which role a profile can
serve without a second call.

### `POST /api/provider-profiles`

Body:

```json
{
  "platform": "hermes",
  "name": "Local Hermes",
  "models": [{ "id": "gpt-5.4-mini" }],
  "role_defaults": {
    "worker": "gpt-5.4-mini",
    "orchestrator": null,
    "reviewer": null
  },
  "tool_permissions": {
    "allowed_tools": [],
    "denied_tools": [],
    "filesystem_scope": "workspace",
    "network_access": false
  }
}
```

- `config` and `capabilities` are optional and default to `{}`.
- `tool_permissions.allowed_tools` empty means **the tools this scope permits**, not none:
  reads, workspace writes when the scope allows them, network only when granted, never a
  command or a spawn without an approval path, never MCP. An explicit list narrows that set,
  and `denied_tools` subtracts from either. A profile that lists nothing is the form's
  default, so reading it as "grant nothing" made every profile it created fail its first run
  with `invalid_provider_configuration`.
- 201 with the created profile, in the same shape as the list entry.
- 400 `VALIDATION_ERROR` with `details.issues` for a shape the contract refuses, including a
  role default that names a model the profile does not carry.
- 400 `VALIDATION_ERROR` when any field reads as a credential: `validateNoSecrets` covers the
  whole profile, because a model label carries a key as easily as `config` does.
- 409 `PROFILE_NAME_TAKEN` when a profile of the same platform already has that name — two
  rows a person cannot tell apart is the failure this prevents.

### `PATCH /api/provider-profiles/:id`

Accepts `name`, `models`, `role_defaults`, `tool_permissions`. 200 with the profile.
404 `PROFILE_NOT_FOUND`. 409 `PROFILE_NAME_TAKEN` as above. Editing a profile is always
allowed: runs already launched hold their own platform/model snapshot, so a later edit
changes the next run and never rewrites the record of the last one.

### `DELETE /api/provider-profiles/:id`

204 when nothing references it. 409 `PROFILE_IN_USE` with
`details: { board_count, stage_count, node_count, run_count }` when a board default, a stage
default or reviewer, a node override or reviewer, or a run points at it. A run reference alone
is `PROFILE_IN_USE` too: deleting the profile under a run would make its record unreadable.
The count and the delete are one transaction, so a run cannot be created between them.

### `GET /api/nodes/:id/executor-resolution`

The engine's own answer to "can this node start, and if not, which level is empty":

```json
{
  "resolution": {
    "ok": false,
    "platform": "hermes",
    "profile_id": null,
    "model": null,
    "issues": [
      {
        "code": "executor_profile_missing",
        "level": "board",
        "reason": "no default executor profile",
        "message": "No executor profile is assigned by the node, stage, or board."
      }
    ]
  }
}
```

`level` is one of `node`, `stage`, `board`, `profiles`. The screen renders this verdict; it
does not re-derive the walk, because a second implementation drifts and enables Run on work
the engine refuses.

### `PATCH /api/boards/:id`

Accepts `name`, `goal`, `default_executor_profile_id` (nullable). 200 with the board.
404 `BOARD_NOT_FOUND`. 400 `VALIDATION_ERROR` when the profile id does not exist, or when it
carries no worker role default naming one of its own declared models. That is the rule run
start applies — a fallback to "the first model in the list" would accept a board that looks
configured and refuses every run with `executor_model_missing`.

`POST /api/boards` accepts `default_executor_profile_id` with the same validation.

### `POST /api/nodes/:id/runs`

Unchanged, except that its 409 `EXECUTOR_UNAVAILABLE` must carry `details.issues` naming every
level that was empty:

```json
{
  "error": {
    "code": "EXECUTOR_UNAVAILABLE",
    "message": "No executor resolves for this node.",
    "details": {
      "issues": [{ "level": "stage", "reason": "no executor profile" }]
    }
  }
}
```

## Screen behaviour

1. A **Settings** surface is reachable from the app header and lists every profile: platform,
   name, model count, and the worker model in use.
2. **Add profile** asks for platform, name, at least one model id, the three role defaults,
   filesystem scope, network access, and optional allowed/denied tool lists. It submits once
   and reports the engine's refusal verbatim when the engine refuses.
3. **Edit profile** opens the same form filled in; **Delete profile** confirms first and, when
   the engine answers `PROFILE_IN_USE`, says how many boards, stages and nodes point at it
   instead of closing.
4. **Board settings** edits the board name, goal, and its default executor profile, with an
   explicit "no default" choice.
5. Stage settings' executor and reviewer selects list profiles created in this session without
   a page reload.
6. A task shows **Run** when its executor resolves and a disabled Run with the engine's reason
   when it does not. Starting a run shows the queued run and its state; the board updates as
   the run moves.
7. With no profiles at all, the Settings surface and the task panel both name the next action:
   add a profile so work can run.

Every error text a person sees is the engine's message or a restatement of its issue list.
The screen does not invent a cause it was not given.

## Tests this contract expects

- Engine: create/list/patch/delete a profile; the duplicate-name refusal; the credential
  refusal; `PROFILE_IN_USE` counts for a board default and for a run; board PATCH setting and
  clearing the default; `POST /api/boards` with a default.
- Screen: the settings list and empty state, the create form payload, the in-use refusal, the
  board default selector, the task's disabled Run naming its reason, and a Started run
  appearing on the board.

## Effort

A profile carries `effort`, one of the levels its platform advertises:

| platform | flag                  | levels                                                              |
| -------- | --------------------- | ------------------------------------------------------------------- |
| hermes   | `--reasoning <level>` | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` |
| claude   | `--effort <level>`    | `low`, `medium`, `high`, `xhigh`, `max`                             |

`effort: null` passes no flag and leaves the CLI its own default. The levels above are what
each CLI documents in `--help` today; the endpoint below re-reads them, so a CLI that grows a
level shows it. A profile whose level its platform does not advertise refuses the run with
`invalid_provider_configuration` naming the flag and the level — a setting that cannot be
applied is never silently dropped.

## Detection: `GET /api/platforms`

One call answers "what can this machine run", so the form can fill itself instead of asking a
person to type model ids:

```json
{
  "platforms": [
    {
      "platform": "hermes",
      "binary": {
        "path": "/Users/…/.local/bin/hermes",
        "source": "known_directory"
      },
      "models": [
        { "id": "deepseek-v4.1-flash:1017", "source": "configured" },
        { "id": "glm-5.3-flash", "source": "endpoint" }
      ],
      "effort_levels": [
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra"
      ]
    },
    {
      "platform": "claude",
      "binary": {
        "path": "/Users/…/.local/bin/claude",
        "source": "known_directory"
      },
      "models": [{ "id": "sonnet", "source": "documented" }],
      "effort_levels": ["low", "medium", "high", "xhigh", "max"]
    }
  ]
}
```

Sources, in the order they are tried:

- `configured` — what the CLI itself says it runs: Hermes `profile list` names the model, and
  `~/.hermes/config.yaml` names the default.
- `endpoint` — the models the configured endpoint advertised on its last live query, which
  Hermes caches in `~/.hermes/cache/endpoint_model_metadata.json`.
- `catalog` — the curated model catalog, for machines that have never queried a live endpoint.
- `documented` — Claude's documented aliases, used when `--help` cannot be parsed.

The call reads files and runs `--version`/`help` probes only. It never reads a credential and
never prints one: a source that would need a key is reported as absent, not fetched.

## Roles

`role_defaults.reviewer` may name the same profile as `role_defaults.worker`. The architecture
wants an independent reviewer, but hiding the only profile a person has leaves them with
"Unassigned" and no way to express intent. The screen shows every profile and marks the one
that matches the executor: a review from the same model and profile is not independent.
