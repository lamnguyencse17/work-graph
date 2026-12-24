# Work Graph desktop shell (Phase 9 — optional)

A Tauri v2 wrapper that opens a native window, starts the local engine, waits
for it to become healthy, loads the local web UI, and stops the engine when the
window closes. It is a shell: it owns no graph, no policy, and no credentials.

Phase 9 in `MASTER_PLAN.md` lists four items. Their status here is:

| Item             | Status                                                               |
| ---------------- | -------------------------------------------------------------------- |
| Native window    | Implemented and opened: the installed bundle runs the engine and UI  |
| Engine lifecycle | Implemented in Rust (`src-tauri/src/engine_lifecycle.rs`), exercised |
| OS notifications | Plugin wiring and capability only; not exercised on a signed build   |
| Packaging        | `node scripts/verify-desktop.mjs --build` bundles unsigned; signing is out of scope |

## Layout

```
apps/desktop/
  README.md
  ui/index.html                  bundled fallback page (frontendDist)
  src-tauri/
    Cargo.toml
    build.rs
    tauri.conf.json              window, CSP, bundle (macOS .app + .dmg)
    capabilities/default.json    core:default + notification:default
    icons/                       32, 128, 512 PNGs
    src/main.rs                  window, URL selection, shutdown wiring
    src/engine_lifecycle.rs      spawn, bounded health wait, watchdog, kill
```

Tauri v2 expects the Rust crate under `src-tauri/`; that is why `Cargo.toml`,
`build.rs`, `tauri.conf.json` and `src/main.rs` live there rather than at the
`apps/desktop` root.

## Environment

Nothing here is a secret and nothing is stored. All values are read from the
process environment at launch.

| Variable                                 | Required | Default                          | Meaning                                                                      |
| ---------------------------------------- | -------- | -------------------------------- | ---------------------------------------------------------------------------- |
| `LOCAL_TOKEN` / `WORK_GRAPH_LOCAL_TOKEN` | yes      | —                                | Engine bearer token. The shell exits with code 2 if both are unset or empty. |
| `WORK_GRAPH_WEB_URL`                     | no       | `http://127.0.0.1:4318`          | Origin the window loads.                                                     |
| `WORK_GRAPH_ENGINE_CMD`                  | no       | `node`                           | Engine program to spawn.                                                     |
| `WORK_GRAPH_ENGINE_ARGS`                 | no       | `apps/engine/dist/src/server.js` | Whitespace-split argv for the engine.                                        |
| `WORK_GRAPH_ROOT`                        | no       | inherited cwd                    | Working directory for the engine child.                                      |
| `WORK_GRAPH_ENGINE_HOST`                 | no       | `127.0.0.1`                      | Host used for the health probe.                                              |
| `WORK_GRAPH_ENGINE_PORT`                 | no       | `4317`                           | Engine port, also exported to the child.                                     |
| `WORK_GRAPH_ENGINE_READY_TIMEOUT_SECS`   | no       | `20`                             | Bounded wait for `GET /health`.                                              |

The defaults match the real engine contract in `apps/engine/src/server.ts`
(`DEFAULT_ENGINE_HOST = "127.0.0.1"`, `DEFAULT_ENGINE_PORT = 4317`,
`DEFAULT_WEB_PORT = 4318`, token from `LOCAL_TOKEN ?? WORK_GRAPH_LOCAL_TOKEN`).
`GET /health` is registered outside the `/api` auth hook, so the readiness probe
needs no token; the token is optional: the engine now boots without one and its API is ungated, so the app opens on a fresh machine. Set `LOCAL_TOKEN` (or `WORK_GRAPH_LOCAL_TOKEN`) to put the boundary back.

Because the engine entrypoint is the _built_ `dist/src/server.js`, build it first:

```sh
pnpm --filter @work-graph/engine build
```

or point the shell at the dev source instead:

```sh
WORK_GRAPH_ENGINE_CMD=pnpm WORK_GRAPH_ENGINE_ARGS="--filter @work-graph/engine dev"
```

## Commands

The shell is outside `pnpm check`, which walks the JS packages only, so it has its own gate:

```sh
pnpm check:desktop          # cargo check + fmt + clippy + test
pnpm verify:app             # rebuild the bundle, launch it, probe /health and the window's page
node scripts/verify-desktop.mjs --launch --force   # relaunch an existing bundle, quitting a running one

The gate is plain Node rather than bash so it runs on macOS and Windows alike. The
platform-specific parts are only the three questions it has to ask the OS: which
bundle was built (a macOS `.app` or a release `.exe`), what the app's
children are, and what those children are listening on (`lsof` on POSIX,
`Get-NetTCPConnection` on Windows).
```

`verify:app` is the gate that catches what `pnpm check` cannot see: a relative engine path, a
module the bundle cannot resolve, an engine child that never becomes healthy. It launches the
real `.app`, reads the ports its children actually took, and fails unless one answers
`/health` with `status: ok` and one serves a page titled `Work Graph`. Nothing is probed on an
assumed port: the shell picks ephemeral ones.

```sh
cd apps/desktop/src-tauri
cargo check                 # type-check, no bundling
cargo fmt --check           # formatting gate
cargo build --release       # the binary alone

# Bundle .app + .dmg (needs the Tauri CLI, which this machine does not have):
cargo install tauri-cli --version "^2"   # or: pnpm add -D @tauri-apps/cli
cargo tauri build --bundles app,dmg
```

`@tauri-apps/cli` is intentionally **not** added as a package dependency: this
directory has no `package.json`, so the pnpm workspace (`apps/*`) neither
installs it nor gains a lockfile entry. Adding a JS package here would oblige a
lockfile change outside this task's ownership.

## Engine lifecycle behaviour

1. Read the environment. Missing token -> exit code 2 with a stderr message.
2. Spawn the engine with `LOCAL_TOKEN` and `WORK_GRAPH_ENGINE_PORT` in the child
   environment only (never argv, so it does not show in `ps` output).
3. Poll `GET /health` every 250 ms until `WORK_GRAPH_ENGINE_READY_TIMEOUT_SECS`.
   The probe is a hand-rolled HTTP/1.1 request over a loopback `TcpStream` with
   a 500 ms connect/read timeout, so the crate graph stays small.
4. Three distinct outcomes: `ready`, `exited` (child died before health, with the
   last 40 lines of its output in the error), `unresponsive` (bounded timeout).
5. After startup a watchdog thread keeps calling `try_wait()`; a child that dies
   on its own moves the state to `exited` and raises one OS notification. Every
   15 seconds it also asks `GET /health`: two consecutive non-200 answers move
   the state to `wedged` and emit `engine-restart-required` with the sentence to
   show, because an engine that is alive but no longer sweeping, or cannot reach
   its database, keeps its port open and would otherwise read as ready. A good
   answer after that returns the state to `ready`.
6. `WindowEvent::CloseRequested` and `RunEvent::Exit` both call the supervisor's
   idempotent stop routine: it reaps a dead child without signalling it again,
   and terminates plus waits on a live one.
7. State changes are emitted as the `engine-status` event and mirrored to stderr.

## OS notifications

`tauri-plugin-notification` is initialised in `main.rs` and the
`notification:default` permission is declared in `capabilities/default.json`.
Notifications fire on: engine failed to start, engine exited unexpectedly,
engine never became healthy.

Limit: macOS silently drops notifications from unsigned development builds, so
this wiring is present but unproven here. A signed bundle is required to observe
one. Failures are logged and never take the shell down.

## What is not implemented

- **Notifications unproven.** See the note above; unsigned builds are dropped.
- **No IPC surface.** The window loads the web app as a remote origin with no
  Tauri command access, so a compromised web UI cannot reach the shell API.
  `engine-status` and `engine-restart-required` are emitted but nothing in the
  web app consumes them yet: the prompt is a payload the window can render and an
  OS notification, not a dialog the shell draws itself. A wedged engine still
  needs a person to restart the app; there is no self-restart path yet.
- **Two platforms configured, one exercised.** The bundle targets are `all`, so a
  macOS build produces `.app` + `.dmg` (min 11.0) and a Windows build produces
  NSIS + MSI installers from `icons/icon.ico`. The Windows bundle has not been
  built on a Windows machine yet; `pnpm check:desktop` (cargo check, fmt, clippy,
  test) is what has run there.
- **No auto-update, tray icon, menu, deep links, or crash reporting.**
- **No Rust test suite.** The health probe and state machine are proven by
  `scripts/verify-desktop.mjs` (bundle builds, launches, its engine answers), not
  by unit tests.

## Verified on this machine

`node scripts/verify-desktop.mjs --build` runs `cargo check`, `cargo fmt --check`,
copies the web build into the bundle's resources, and bundles with
`cargo tauri build`. The installed bundle launches, starts the engine, and its
window reaches the engine's port; `node scripts/verify-desktop.mjs --launch`
asserts exactly that, and the engine it starts reports `/health` 200.
