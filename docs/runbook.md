# Recovery runbook

What to do when the engine, the web app, or a provider has got into a state the UI
cannot fix. Every step names the surface it acts on and what tells you it worked.

This is a single-user, local-first system. There is no operator team, no shared
database, and no remote queue: recovery means reading the SQLite file and the raw
provider streams, and deciding which of them is authoritative.

## Where the state lives

| What                              | Where                                                  | Note                                   |
| --------------------------------- | ------------------------------------------------------ | -------------------------------------- |
| Graph, runs, events, interactions | `${WORK_GRAPH_DATA_ROOT}/work-graph.sqlite`            | the only durable store                 |
| Raw provider streams              | `${WORK_GRAPH_HERMES_RAW_ROOT}/<runId>/stream.jsonl`   | outside every workspace, private modes |
| Run workspaces                    | `${WORK_GRAPH_WORKSPACE_ROOT}/<board>/<node>/run-<id>` | 0700, one per attempt                  |
| Engine token                      | environment (`LOCAL_TOKEN`)                            | never stored in SQLite                 |

Before touching anything, copy the SQLite file and the raw root somewhere safe. A
copy is also the only way to answer "what did the provider actually say" after a
restart has erased the evidence from memory.

## A run is stuck in `running`

Symptom: the board shows a run in flight long after the provider should have
finished, and the console's last event is old.

1. Read the run's lease: `run_started_at`, `heartbeat_at`, `lease_owner`,
   `lease_expires_at`. A lease that has expired means the supervisor's reclaim path
   owns it and the next sweep will settle it as `reclaimed` — check that the sweep
   is running before intervening.
2. A live lease with no heartbeat means the process died holding it. Stop the
   engine, then either let the sweep reclaim on restart, or write the terminal
   state by hand only if you have the raw stream to justify it.
3. Never rewrite a run to `completed` without a terminal provider record. The
   completion summary is the only thing the next attempt inherits; inventing one
   hides the failure from the reviewer that would otherwise catch it.

Tells it worked: the run settles once, its event list ends with exactly one terminal
event, and no second terminal event appears on the next engine start.

## A run failed with `provider_error` and no detail

The adapter maps an unexpected throw to `provider_error`. The detail is in the raw
stream and the engine's own error channel, not in the run row.

1. Read `${RAW_ROOT}/<runId>/stream.jsonl` — the last record before the exit says
   what the provider was doing.
2. If the file is missing, the child never started: check the profile resolves, the
   binary exists, and the token is present in the environment.
3. A gateway refusal prints before any stream record. `Unsupported gateway CLI
options: …` is a CLI-version mismatch, not a run failure — the adapter's argv is
   wrong for the installed binary, and the fix is in the adapter, not the data.

## The engine will not start

| Symptom                               | Cause                                         | Action                                                                                                                                                 |
| ------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EADDRINUSE` on the engine port       | a previous engine still holds it              | `lsof -ti TCP:<port> -sTCP:LISTEN`, then stop that pid. A second engine serving the same port answers with stale code — never read it as a fresh build |
| Boot validation refuses a profile     | the profile is not what the adapter can run   | the error names the field; fix the profile row, not the code                                                                                           |
| `provider_session_mismatch` on resume | the provider came back as a different session | the run is a fork; let it fail and start a fresh attempt. Do not edit `provider_session_id` to make it resume                                          |

## A migration or a duplicated row

The engine refuses to start on a schema it does not recognise. Two options, in this
order: restore the backup copy, or run the migration step in isolation against the
copy and read its output. Never delete `work-graph.sqlite` to "reset" — that
destroys every run's history, which is the only record of what the agents did.

## Event replay is wrong after a restart

SSE clients resume with `Last-Event-ID`. A client that receives a duplicate or a gap
is reading events it should not, and that is a bug, not a state to repair. Confirm by
replaying from the run's own event ids: the sequence must be strictly increasing with
no repeats. Do not "fix" a client by widening its filter.

## Provider credentials

The engine stores references, not secrets: a profile names an environment variable
(`api_key_env`), and the value is read from the environment at spawn time. If a
credential appears in an event payload, a brief, or a raw stream, that is a security
defect — stop, keep the evidence, and rotate the credential. The schema rejects
secret-shaped values in durable payloads, so the interesting question is which path
bypassed the schema.

## A finished run whose card did not move

A lane can name the state a finished card advances to (`advance_on_complete`), and the
engine moves the card there — unless that lane's approval policy is anything but
`none`. The card then keeps `advance_pending` in its metadata and shows which lane is
waiting (`ready for Decision`), because entering a lane that asks a person is the
person's move.

1. Read the note: `select metadata from nodes where id = '<node>'`. It names the run,
   the lane the card is in, and the lane waiting.
2. If the lane is the one you want, move the card from the inspector; the person's move
   is the approval, and the note disappears with the lane change.
3. If runs in this lane should move on their own, change `advance_on_complete` to a lane
   whose policy is `none` — do not relax the approval policy of the lane that was
   asking, which is the gate the product depends on.

A card that has no note and did not move is a different case: the lane names no
`advance_on_complete`, and nothing was expected to happen.

## Installing a build over the installed app

The bundle at `/Applications/Work Graph.app` runs its own engine, so it has to be
stopped before the database is copied or the bundle replaced.

1. Find the two processes: the shell (`ps -ax -o pid,command | grep
   "[M]acOS/work-graph-desktop"`) and its engine
   (`... | grep "engine-resources/engine/engine[.]mjs"`), then `kill -TERM` both and
   wait for them to exit.
2. Archive the old bundle under `~/Library/Application Support/dev.workgraph.desktop/archive/`
   rather than deleting it, copy the new `Work Graph.app` from
   `apps/desktop/src-tauri/target/release/bundle/macos/`, and delete
   `…/dev.workgraph.desktop/engine/engine.owner` so a stale owner cannot win the lock.
3. Open the app, then read the owner file (it is `{"owner": "engine_…", "pid": <n>}`);
   the port is whatever that pid listens on: `lsof -nP -a -p <pid> -iTCP -sTCP:LISTEN`.
   `GET /health` on that port answers `200` when the engine is ready.

Never write the live SQLite while the app or its engine is running.

## Windows

The recovery steps above name POSIX tools. The same facts are read this way on
Windows, without changing what any of them mean.

| Question | POSIX | Windows |
| -------- | ----- | ------- |
| What holds a port | `lsof -ti TCP:<port> -sTCP:LISTEN` | `netstat -ano -p tcp`, then the pid of the row whose local address ends in the port and whose state is LISTENING |
| What a pid is | `ps -p <pid>` | `Get-CimInstance Win32_Process -Filter 'ProcessId = <pid>'` |
| What a pid listens on | `lsof -nP -a -p <pid> -iTCP -sTCP:LISTEN` | `Get-NetTCPConnection -OwningProcess <pid> -State Listen` |
| Stop a pid | `kill -TERM <pid>` | `taskkill /pid <pid> /t` (add `/f` to insist) |
| Where the app keeps state | `~/Library/Application Support/dev.workgraph.desktop` | `%APPDATA%\dev.workgraph.desktop` |

Two Windows-only details matter for recovery. A file another process still holds
open cannot be removed or replaced, which is why the installed app is stopped
before its database is copied; and a killed shell does not take its engine with it,
so `taskkill /t` is the form that ends a tree rather than one process.

## When to stop and ask

Stop rather than improvise when the fix would change what a run _means_: forging a
completion, re-homing a run to another profile, or clearing a session id. Those are
the three operations that make the graph lie about work that happened.

## A run that outlives its process

Recovery reclaims runs whose lease belongs to another process before it looks at the
clock, so a restart settles the runs the previous process was holding and emits
`run.reclaimed` with the reason "Engine restarted." A run whose lease expired while this
process stayed alive is settled the same way with "Lease expired."

If a run still shows `running` and retry refuses, the node's activity list names the run;
read `select id, status, lease_owner, lease_expires_at from runs where id = <run_id>`
before touching it, and settle it by hand only when that row is clearly abandoned:

```sql
update runs set status = 'failed' where id = <run_id>;
```

Do not delete the row: the audit trail is the point of the table.
