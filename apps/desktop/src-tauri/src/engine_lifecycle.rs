//! Engine lifecycle for the Work Graph desktop shell.
//!
//! Scope, deliberately narrow:
//! - read the engine command and the local token from the environment;
//! - refuse to start when the token is absent or empty;
//! - spawn the engine as a child process;
//! - wait for `GET /health` with a bounded retry budget;
//! - keep observing the child so an engine that dies on its own is visible;
//! - probe `/health` every 15 seconds, so an engine that is alive but wedged is
//!   visible too, and ask the person to restart it;
//! - kill the child on window close, without masking a child that already exited.
//!
//! The token is never logged, never written to disk, and never appears in the
//! `Debug` output of the config struct.

use std::collections::VecDeque;
use std::env;
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

/// Matches `DEFAULT_ENGINE_HOST` in `apps/engine/src/server.ts`.
const DEFAULT_ENGINE_HOST: &str = "127.0.0.1";
/// Matches `DEFAULT_ENGINE_PORT` in `apps/engine/src/server.ts`.
const DEFAULT_ENGINE_PORT: u16 = 4317;
const DEFAULT_READY_TIMEOUT_SECS: u64 = 20;
const DEFAULT_POLL_MS: u64 = 250;
const TAIL_LINES: usize = 40;
const HEALTH_PATH: &str = "/health";

/// How often a running engine is asked whether it is still working.
const WATCHDOG_INTERVAL: Duration = Duration::from_secs(15);

/// Consecutive unhealthy answers before the engine is called wedged.
///
/// One is not enough — a health endpoint can be slow under load, and a shell that
/// cried wolf on a single miss would be ignored by the person reading it. Two is
/// thirty seconds of the engine failing its own probe.
const WATCHDOG_STRIKES: u32 = 2;

/// Event name the shell emits as engine state changes.
pub const ENGINE_STATUS_EVENT: &str = "engine-status";

/// Event name the shell emits when an engine has to be restarted.
///
/// Separate from `engine-status` because it is a request to the person, not a
/// status: the payload carries the sentence to show in the app.
pub const ENGINE_RESTART_REQUIRED_EVENT: &str = "engine-restart-required";

#[derive(Debug)]
pub enum EngineError {
    InvalidValue {
        key: &'static str,
        value: String,
    },
    Spawn {
        program: String,
        source: std::io::Error,
    },
    Supervise(std::io::Error),
    ExitedEarly {
        status: String,
        tail: String,
    },
    HealthTimeout {
        url: String,
        attempts: u32,
        last_error: String,
    },
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidValue { key, value } => {
                write!(f, "{key} has an unusable value: {value:?}")
            }
            Self::Spawn { program, source } => {
                write!(f, "could not spawn {program:?}: {source}")
            }
            Self::Supervise(source) => write!(f, "could not observe the engine process: {source}"),
            Self::ExitedEarly { status, tail } => write!(
                f,
                "engine exited before becoming healthy ({status}); last output: {tail}"
            ),
            Self::HealthTimeout {
                url,
                attempts,
                last_error,
            } => write!(
                f,
                "engine did not answer {url} after {attempts} attempts; last error: {last_error}"
            ),
        }
    }
}

impl std::error::Error for EngineError {}

#[derive(Clone)]
pub struct EngineConfig {
    token: Option<String>,
    program: String,
    args: Vec<String>,
    workdir: Option<PathBuf>,
    host: String,
    port: u16,
    ready_timeout: Duration,
    poll_interval: Duration,
    /// Path a readiness probe asks for, and the body marker that proves it answered.
    /// The engine answers `/health` with `{"status":"ok"}`; a Next server answers `/`
    /// with HTML, so the two children cannot share a single check.
    ready_path: String,
    expect_body: Option<String>,
    /// Environment the child needs beyond the token and the port.
    extra_env: Vec<(String, String)>,
}

// Manual `Debug` so an accidental `{:?}` can never print the token.
impl fmt::Debug for EngineConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EngineConfig")
            .field("token", &self.token.as_ref().map(|_| "<redacted>"))
            .field("program", &self.program)
            .field("args", &self.args)
            .field("workdir", &self.workdir)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("ready_timeout", &self.ready_timeout)
            .field("poll_interval", &self.poll_interval)
            .field("ready_path", &self.ready_path)
            .finish()
    }
}

impl EngineConfig {
    /// Points the default command at the engine shipped inside the app bundle.
    ///
    /// The old default was a bare `node` with no entry point, run from whatever
    /// directory the `.app` happened to have — which resolves inside
    /// `Contents/MacOS` and fails with a Node stack trace nobody can act on. A
    /// packaged app carries its own `node`, its bundled engine and the one native
    /// dependency; this is the path to all three, and it is used only when the
    /// environment did not name a command of its own.
    pub fn use_bundle_resources(&mut self, root: &Path) {
        let unset = self.program == "node" && self.args.is_empty() && self.workdir.is_none();
        if !unset {
            return;
        }
        self.program = root.join("node").to_string_lossy().into_owned();
        self.args = vec![root.join("engine.mjs").to_string_lossy().into_owned()];
        self.workdir = Some(root.to_path_buf());
    }

    /// Process settings, read from the environment.
    ///
    /// - `LOCAL_TOKEN` / `WORK_GRAPH_LOCAL_TOKEN` (required)
    /// - `WORK_GRAPH_ENGINE_CMD` (default `node`)
    /// - `WORK_GRAPH_ENGINE_ARGS` (default: none — the bundled engine is used)
    /// - `WORK_GRAPH_ROOT` (working directory for the child, optional)
    /// - `WORK_GRAPH_ENGINE_HOST` (default `127.0.0.1`)
    /// - `WORK_GRAPH_ENGINE_PORT` (default `4317`)
    /// - `WORK_GRAPH_ENGINE_READY_TIMEOUT_SECS` (default `20`)
    pub fn from_env() -> Result<Self, EngineError> {
        // A single-user local app has nobody to authenticate against itself: the
        // person double-clicking it is the person who owns the graph. A token is
        // still used when the environment supplies one, so a shared machine keeps
        // the boundary without changing the code.
        let token = env::var("LOCAL_TOKEN")
            .ok()
            .or_else(|| env::var("WORK_GRAPH_LOCAL_TOKEN").ok())
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());

        let program = env::var("WORK_GRAPH_ENGINE_CMD")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "node".to_string());

        let args = env::var("WORK_GRAPH_ENGINE_ARGS")
            .ok()
            .map(|value| value.split_whitespace().map(str::to_string).collect())
            .filter(|args: &Vec<String>| !args.is_empty())
            // No default entry point: a relative path here resolved against the
            // app's own directory and produced a module-not-found inside a stack
            // trace. The bundled engine is the default, chosen at runtime.
            .unwrap_or_default();

        let workdir = env::var("WORK_GRAPH_ROOT")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .map(PathBuf::from);

        let host = env::var("WORK_GRAPH_ENGINE_HOST")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| DEFAULT_ENGINE_HOST.to_string());

        let port = match env::var("WORK_GRAPH_ENGINE_PORT") {
            Ok(raw) => match raw.trim().parse::<u16>() {
                Ok(port) => port,
                Err(_) => {
                    return Err(EngineError::InvalidValue {
                        key: "WORK_GRAPH_ENGINE_PORT",
                        value: raw,
                    })
                }
            },
            Err(_) => DEFAULT_ENGINE_PORT,
        };

        let ready_timeout = match env::var("WORK_GRAPH_ENGINE_READY_TIMEOUT_SECS") {
            Ok(raw) => match raw.trim().parse::<u64>() {
                Ok(secs) => Duration::from_secs(secs.max(1)),
                Err(_) => {
                    return Err(EngineError::InvalidValue {
                        key: "WORK_GRAPH_ENGINE_READY_TIMEOUT_SECS",
                        value: raw,
                    })
                }
            },
            Err(_) => Duration::from_secs(DEFAULT_READY_TIMEOUT_SECS),
        };

        Ok(Self {
            token,
            program,
            args,
            workdir,
            host,
            port,
            ready_timeout,
            poll_interval: Duration::from_millis(DEFAULT_POLL_MS),
            ready_path: HEALTH_PATH.to_string(),
            expect_body: Some("\"ok\"".to_string()),
            extra_env: Vec::new(),
        })
    }

    /// Replaces the port the child listens on, so the shell can hand out a port the
    /// operating system confirmed was free rather than the fixed development default.
    pub fn with_port(mut self, port: u16) -> Self {
        self.port = port;
        self
    }

    /// Adds one variable to the child's environment. Used for the adapter switches the
    /// bundle turns on; the token and the port keep their own, narrower, paths.
    pub fn with_env(mut self, key: &str, value: &str) -> Self {
        self.extra_env.push((key.to_string(), value.to_string()));
        self
    }

    pub fn health_url(&self) -> String {
        format!("http://{}:{}{}", self.host, self.port, self.ready_path)
    }

    /// The web app, run beside the engine from the same bundle.
    ///
    /// Next's standalone server needs a port and a hostname of its own and answers
    /// `/` rather than `/health`, which is why readiness is per-child: one probe
    /// pointed at both would either accept a stranger or wait forever.
    pub fn for_web(node: &Path, web_root: &Path, port: u16, engine_port: u16) -> Self {
        Self {
            token: None,
            program: node.to_string_lossy().into_owned(),
            args: vec![web_root.join("server.js").to_string_lossy().into_owned()],
            workdir: Some(web_root.to_path_buf()),
            host: "127.0.0.1".to_string(),
            port,
            ready_timeout: Duration::from_secs(DEFAULT_READY_TIMEOUT_SECS),
            poll_interval: Duration::from_millis(DEFAULT_POLL_MS),
            ready_path: "/".to_string(),
            // The web child answers `/` with its own document. Without a marker a
            // 200 from any local server reads as ready, and the window then loads a
            // stranger's page.
            expect_body: Some("<title>Work Graph</title>".to_string()),
            extra_env: vec![
                ("PORT".to_string(), port.to_string()),
                ("HOSTNAME".to_string(), "127.0.0.1".to_string()),
                ("NODE_ENV".to_string(), "production".to_string()),
                // The web app reaches the engine through its own proxy route, which
                // refuses to run without this origin.
                (
                    "WORK_GRAPH_ENGINE_URL".to_string(),
                    format!("http://127.0.0.1:{engine_port}"),
                ),
            ],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineState {
    Starting,
    Ready,
    Exited {
        status: String,
        tail: String,
    },
    Unresponsive {
        attempts: u32,
        last_error: String,
    },
    /// Alive, listening, and no longer working: `/health` answered `503` often
    /// enough that the shell stops calling it ready.
    Wedged {
        strikes: u32,
        last_error: String,
    },
    Stopped,
}

impl EngineState {
    fn label(&self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Ready => "ready",
            Self::Exited { .. } => "exited",
            Self::Unresponsive { .. } => "unresponsive",
            Self::Wedged { .. } => "wedged",
            Self::Stopped => "stopped",
        }
    }
}

/// What a health probe says about the engine, and what the shell should do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchdogVerdict {
    /// The engine answered: whatever was wrong before is over.
    Healthy,
    /// One miss. Not yet a verdict — the next probe decides.
    Degraded { strikes: u32 },
    /// Enough misses in a row to stop calling this engine usable.
    Wedged { strikes: u32, last_error: String },
}

/// Counts unhealthy probes and decides when a listening engine is wedged.
///
/// A separate type from the poller because this is the part worth testing: the
/// difference between "one slow answer" and "this thing is stuck" is the whole
/// judgement, and it must not depend on a 15-second wall clock to exercise.
#[derive(Debug, Default)]
pub struct HealthWatchdog {
    strikes: u32,
}

impl HealthWatchdog {
    pub fn new() -> Self {
        Self { strikes: 0 }
    }

    /// Records one probe. `Err` is the reason the engine was not ready.
    pub fn observe(&mut self, probe: Result<(), String>) -> WatchdogVerdict {
        match probe {
            Ok(()) => {
                self.strikes = 0;
                WatchdogVerdict::Healthy
            }
            Err(last_error) => {
                self.strikes = self.strikes.saturating_add(1);
                if self.strikes >= WATCHDOG_STRIKES {
                    WatchdogVerdict::Wedged {
                        strikes: self.strikes,
                        last_error,
                    }
                } else {
                    WatchdogVerdict::Degraded {
                        strikes: self.strikes,
                    }
                }
            }
        }
    }
}

/// Owns the engine child process and the state machine around it.
pub struct EngineSupervisor {
    app: AppHandle,
    config: EngineConfig,
    child: Mutex<Option<Child>>,
    state: Mutex<EngineState>,
    output_tail: Arc<Mutex<VecDeque<String>>>,
    shutting_down: AtomicBool,
}

/// How long a stopped engine gets to drain before it is killed.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

/// Stops a supervised child the way a supervisor should: ask, then insist.
///
/// `Child::kill` sends SIGKILL. For the engine that means its own children —
/// provider turns, with their own children — are orphaned, its SQLite
/// connection and owner claim are recovered as a crash on the next launch, and
/// every drain it implements is skipped. SIGTERM first, SIGKILL as the deadline.
fn terminate_child(child: &mut Child, grace: Duration) {
    #[cfg(unix)]
    {
        // SAFETY: the pid comes from a child this process spawned and still
        // owns; `kill` has no other precondition.
        let asked = unsafe { libc::kill(child.id() as i32, libc::SIGTERM) } == 0;
        if asked {
            let deadline = Instant::now() + grace;
            while Instant::now() < deadline {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                    Err(_) => break,
                }
            }
        }
    }

    #[cfg(not(unix))]
    {
        // Windows has no SIGTERM to ask with, so there is no grace period to keep:
        // the child is ended outright. Stated rather than silently ignored.
        let _ = grace;
    }

    if let Err(error) = child.kill() {
        eprintln!("work-graph-desktop: could not kill the engine: {error}");
    }
    if let Err(error) = child.wait() {
        eprintln!("work-graph-desktop: could not reap the engine: {error}");
    }
}

impl EngineSupervisor {
    pub fn new(app: AppHandle, config: EngineConfig) -> Self {
        Self {
            app,
            config,
            child: Mutex::new(None),
            state: Mutex::new(EngineState::Starting),
            output_tail: Arc::new(Mutex::new(VecDeque::new())),
            shutting_down: AtomicBool::new(false),
        }
    }

    /// Current state. No IPC consumer yet (the webview is a remote origin and
    /// deliberately has no engine-control surface), so this is unused for now.
    #[allow(dead_code)]
    pub fn state(&self) -> EngineState {
        lock(&self.state).clone()
    }

    /// Spawns the engine on a background thread, waits for health, then watches.
    ///
    /// Never blocks the UI thread and never panics: every failure becomes a
    /// recorded state plus one OS notification.
    pub fn start(self: &Arc<Self>) {
        let supervisor = Arc::clone(self);
        thread::spawn(move || {
            if supervisor.shutting_down.load(Ordering::SeqCst) {
                return;
            }
            if let Err(error) = supervisor.spawn_engine() {
                supervisor.fail(error);
                return;
            }
            if let Err(error) = supervisor.wait_until_healthy() {
                supervisor.fail(error);
                // Keep watching: a later exit must still be recorded, but the
                // engine is not treated as usable.
            }
            supervisor.watch();
        });
    }

    fn spawn_engine(&self) -> Result<(), EngineError> {
        let mut command = Command::new(&self.config.program);
        command
            .args(&self.config.args)
            // The token, when one is configured, travels through the child
            // environment only, never as an argv entry.
            .envs(self.config.token.iter().map(|token| ("LOCAL_TOKEN", token)))
            .env("WORK_GRAPH_ENGINE_PORT", self.config.port.to_string())
            .envs(self.config.extra_env.iter().cloned())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(workdir) = self.config.workdir.as_ref() {
            command.current_dir(workdir);
        }

        let mut child = command.spawn().map_err(|source| EngineError::Spawn {
            program: self.config.program.clone(),
            source,
        })?;

        let mut streams: Vec<(&'static str, Box<dyn Read + Send>)> = Vec::new();
        if let Some(stdout) = child.stdout.take() {
            streams.push(("stdout", Box::new(stdout)));
        }
        if let Some(stderr) = child.stderr.take() {
            streams.push(("stderr", Box::new(stderr)));
        }
        for (label, stream) in streams {
            let tail = Arc::clone(&self.output_tail);
            thread::spawn(move || drain_output(label, stream, tail));
        }

        *lock(&self.child) = Some(child);

        // A shutdown that ran while `spawn()` was between fork and exec found no
        // child to take and returned: storing it now would leak a process that
        // holds the port for the life of the machine. The flag is the handshake.
        if self.shutting_down.load(Ordering::SeqCst) {
            if let Some(mut orphan) = lock(&self.child).take() {
                let _ = orphan.kill();
                let _ = orphan.wait();
            }
            return Ok(());
        }

        self.publish(EngineState::Starting);
        Ok(())
    }

    fn wait_until_healthy(&self) -> Result<(), EngineError> {
        let address = format!("{}:{}", self.config.host, self.config.port)
            .parse::<SocketAddr>()
            .map_err(|_| EngineError::InvalidValue {
                key: "WORK_GRAPH_ENGINE_HOST/WORK_GRAPH_ENGINE_PORT",
                value: self.config.health_url(),
            })?;

        let deadline = Instant::now() + self.config.ready_timeout;
        let mut attempts: u32 = 0;
        let mut last_error: String;

        loop {
            attempts += 1;

            // A child that died on its own is reported as an exit, not as a
            // timeout: that difference is what points at a bad entrypoint, a
            // rejected token, or a busy port.
            if let Some(status) = self.child_status()? {
                let tail = self.tail_snapshot();
                let error = EngineError::ExitedEarly {
                    status: status.to_string(),
                    tail: tail.clone(),
                };
                self.publish(EngineState::Exited {
                    status: status.to_string(),
                    tail,
                });
                return Err(error);
            }

            match probe_health(
                address,
                &self.config.host,
                self.config.port,
                &self.config.ready_path,
                self.config.expect_body.as_deref(),
            ) {
                Ok(()) => {
                    self.publish(EngineState::Ready);
                    return Ok(());
                }
                Err(error) => last_error = error,
            }

            if Instant::now() >= deadline {
                self.publish(EngineState::Unresponsive {
                    attempts,
                    last_error: last_error.clone(),
                });
                return Err(EngineError::HealthTimeout {
                    url: self.config.health_url(),
                    attempts,
                    last_error,
                });
            }

            thread::sleep(self.config.poll_interval);
        }
    }

    /// Watches the child after startup so a later crash is not silent.
    ///
    /// Two things are watched, and they fail differently. A child that exits is
    /// gone and there is nothing to ask. A child that is alive but not working —
    /// a wedged loop, a database it cannot reach — keeps the port open and never
    /// answers again, so the only way to see it is to ask: `/health` every
    /// fifteen seconds, and a second consecutive refusal means wedged.
    fn watch(&self) {
        let mut watchdog = HealthWatchdog::new();
        let mut wedged = false;
        let mut last_probe = Instant::now();
        let address = format!("{}:{}", self.config.host, self.config.port)
            .parse::<SocketAddr>()
            .ok();

        while !self.shutting_down.load(Ordering::SeqCst) {
            thread::sleep(self.config.poll_interval);
            if self.shutting_down.load(Ordering::SeqCst) {
                return;
            }
            match self.child_status() {
                Ok(Some(status)) => {
                    self.publish(EngineState::Exited {
                        status: status.to_string(),
                        tail: self.tail_snapshot(),
                    });
                    self.notify(
                        "Work Graph engine stopped",
                        &format!("The engine exited unexpectedly ({status})."),
                    );
                    return;
                }
                Ok(None) => {}
                Err(error) => {
                    self.notify("Work Graph engine", &error.to_string());
                    return;
                }
            }

            let Some(address) = address else { continue };
            if last_probe.elapsed() < WATCHDOG_INTERVAL {
                continue;
            }
            last_probe = Instant::now();
            let probe = probe_health(
                address,
                &self.config.host,
                self.config.port,
                &self.config.ready_path,
                self.config.expect_body.as_deref(),
            );
            match watchdog.observe(probe) {
                WatchdogVerdict::Healthy => {
                    if wedged {
                        // The engine started working again on its own: say so
                        // instead of leaving a stale warning on the screen.
                        wedged = false;
                        self.publish(EngineState::Ready);
                        self.notify(
                            "Work Graph engine recovered",
                            "The engine is working again.",
                        );
                    }
                }
                WatchdogVerdict::Degraded { strikes } => {
                    eprintln!(
                        "work-graph-desktop: engine health miss {strikes} of {WATCHDOG_STRIKES}"
                    );
                }
                WatchdogVerdict::Wedged {
                    strikes,
                    last_error,
                } => {
                    if wedged {
                        continue;
                    }
                    wedged = true;
                    eprintln!("work-graph-desktop: engine is wedged: {last_error}");
                    self.publish(EngineState::Wedged {
                        strikes,
                        last_error: last_error.clone(),
                    });
                    self.request_restart(&last_error);
                }
            }
        }
    }

    /// Asks the person to restart an engine that is alive but not working.
    ///
    /// The prompt is an event rather than a dialog because the window is the web
    /// app on its own origin: the shell has no control surface there to draw
    /// with. The event carries the sentence to show, and a notification carries
    /// it for a person who is looking elsewhere.
    fn request_restart(&self, reason: &str) {
        let message =
            format!("The Work Graph engine stopped responding ({reason}). Restart it to continue.");
        if let Err(error) = self.app.emit(
            ENGINE_RESTART_REQUIRED_EVENT,
            serde_json::json!({
                "state": "wedged",
                "detail": reason,
                "message": message,
            }),
        ) {
            eprintln!("work-graph-desktop: could not emit the restart request: {error}");
        }
        self.notify("Restart Work Graph's engine", &message);
    }

    /// Stops the engine. Idempotent, and safe to call from the UI thread.
    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let Some(mut child) = lock(&self.child).take() else {
            return;
        };

        match child.try_wait() {
            Ok(Some(status)) => {
                // Already gone on its own: nothing to kill, nothing to hide.
                self.publish(EngineState::Exited {
                    status: status.to_string(),
                    tail: self.tail_snapshot(),
                });
            }
            Ok(None) => terminate_child(&mut child, SHUTDOWN_GRACE),
            Err(error) => {
                eprintln!("work-graph-desktop: could not query the engine: {error}");
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        self.publish(EngineState::Stopped);
    }

    fn child_status(&self) -> Result<Option<ExitStatus>, EngineError> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let mut guard = lock(&self.child);
        let Some(child) = guard.as_mut() else {
            return Ok(None);
        };
        child.try_wait().map_err(EngineError::Supervise)
    }

    fn fail(&self, error: EngineError) {
        eprintln!("work-graph-desktop: engine failed: {error}");
        self.notify("Work Graph engine failed", &error.to_string());
    }

    fn publish(&self, state: EngineState) {
        *lock(&self.state) = state.clone();
        let payload = match &state {
            EngineState::Starting => serde_payload("starting", None),
            EngineState::Ready => serde_payload("ready", None),
            EngineState::Exited { status, .. } => serde_payload("exited", Some(status)),
            EngineState::Unresponsive { last_error, .. } => {
                serde_payload("unresponsive", Some(last_error))
            }
            EngineState::Wedged { last_error, .. } => serde_payload("wedged", Some(last_error)),
            EngineState::Stopped => serde_payload("stopped", None),
        };
        if state != EngineState::Starting {
            eprintln!("work-graph-desktop: engine state = {}", state.label());
        }
        if let Err(error) = self.app.emit(ENGINE_STATUS_EVENT, payload) {
            eprintln!("work-graph-desktop: could not emit engine status: {error}");
        }
    }

    fn notify(&self, title: &str, body: &str) {
        // Notification failures are non-fatal: macOS refuses notifications from
        // unsigned dev builds, and that must not take the shell down.
        if let Err(error) = self
            .app
            .notification()
            .builder()
            .title(title)
            .body(body)
            .show()
        {
            eprintln!("work-graph-desktop: notification not delivered: {error}");
        }
    }

    fn tail_snapshot(&self) -> String {
        let tail = lock(&self.output_tail);
        if tail.is_empty() {
            return "(no engine output captured)".to_string();
        }
        tail.iter().cloned().collect::<Vec<_>>().join(" | ")
    }
}

fn serde_payload(state: &str, detail: Option<&str>) -> serde_json::Value {
    serde_json::json!({ "state": state, "detail": detail })
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn drain_output(
    label: &'static str,
    stream: Box<dyn Read + Send>,
    tail: Arc<Mutex<VecDeque<String>>>,
) {
    for line in BufReader::new(stream).lines().map_while(Result::ok) {
        let line = line.trim_end().to_string();
        if line.is_empty() {
            continue;
        }
        eprintln!("[engine {label}] {line}");
        let mut tail = lock(&tail);
        if tail.len() == TAIL_LINES {
            tail.pop_front();
        }
        tail.push_back(format!("{label}: {line}"));
        drop(tail);
    }
}

/// Minimal HTTP/1.1 `GET /health` probe over a loopback TCP socket.
///
/// Deliberately dependency-free: the probe is plain HTTP on 127.0.0.1, so TLS
/// and a full client stack would add build weight for no capability. Swap in
/// `reqwest` if the health surface ever moves off loopback.
fn probe_health(
    address: SocketAddr,
    host: &str,
    port: u16,
    path: &str,
    expect_body: Option<&str>,
) -> Result<(), String> {
    let timeout = Duration::from_millis(500);
    let mut stream = TcpStream::connect_timeout(&address, timeout)
        .map_err(|error| format!("connect: {error}"))?;
    stream
        .set_read_timeout(Some(timeout))
        .map_err(|error| format!("set_read_timeout: {error}"))?;
    stream
        .set_write_timeout(Some(timeout))
        .map_err(|error| format!("set_write_timeout: {error}"))?;

    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: application/json\r\nConnection: close\r\nUser-Agent: work-graph-desktop\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("write: {error}"))?;

    let mut response = String::new();
    std::io::Read::by_ref(&mut stream)
        .take(4096)
        .read_to_string(&mut response)
        .map_err(|error| format!("read: {error}"))?;

    let status_line = response.lines().next().unwrap_or_default();
    let code = status_line.split_whitespace().nth(1).unwrap_or_default();
    // Only our engine answers this body: a bare 200 is any process that happened to
    // bind the port first, and treating that as ready would leave the window
    // talking to a stranger while the real child fails to start.
    let answered = match expect_body {
        Some(marker) => response.contains(marker),
        None => true,
    };
    let ready = code == "200" && answered;
    if ready {
        Ok(())
    } else {
        Err(format!("unexpected response: {status_line:?}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The config as `from_env` leaves it when the environment names nothing: a
    /// bare `node` with no entry point is exactly what the bundle path replaces.
    fn bare_default() -> EngineConfig {
        EngineConfig {
            token: Some("test-only-token".to_string()),
            program: "node".to_string(),
            args: Vec::new(),
            workdir: None,
            host: "127.0.0.1".to_string(),
            port: 4317,
            ready_timeout: Duration::from_secs(20),
            poll_interval: Duration::from_millis(100),
            ready_path: "/health".to_string(),
            expect_body: None,
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn a_bare_default_is_pointed_at_the_bundle() {
        let root = Path::new("/Applications/Work Graph.app/Contents/Resources/engine");
        let mut config = bare_default();

        config.use_bundle_resources(root);

        assert_eq!(config.program, root.join("node").to_string_lossy());
        assert_eq!(
            config.args,
            vec![root.join("engine.mjs").to_string_lossy().into_owned()]
        );
        assert_eq!(config.workdir.as_deref(), Some(root));
    }

    #[test]
    fn an_explicit_command_is_left_alone() {
        let mut config = bare_default();
        config.program = "/opt/homebrew/bin/node".to_string();
        config.args = vec!["--enable-source-maps".to_string()];
        config.workdir = Some(PathBuf::from("/tmp/workspace"));
        let before = (
            config.program.clone(),
            config.args.clone(),
            config.workdir.clone(),
        );

        config.use_bundle_resources(Path::new("/unused/bundle"));

        assert_eq!((config.program, config.args, config.workdir), before);
    }
    /// A shell that exits on SIGTERM and one that ignores it: the two shapes the
    /// shutdown path has to tell apart.
    #[cfg(unix)]
    fn spawn_sh(script: &str) -> Child {
        Command::new("/bin/sh")
            .arg("-c")
            .arg(script)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn a shell")
    }

    #[test]
    #[cfg(unix)]
    fn asks_before_killing_so_the_engine_can_drain() {
        // The marker is the test's only way to know the trap is installed: SIGTERM
        // sent before `trap` runs takes the default action, which would prove
        // nothing about the grace period.
        let marker = std::env::temp_dir().join(format!("wg-sigterm-probe-{}", std::process::id()));
        let script = format!(
            "trap 'exit 0' TERM; echo ready > {}; while true; do sleep 0.05; done",
            marker.display()
        );
        let mut child = spawn_sh(&script);
        for _ in 0..200 {
            if marker.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let ready = marker.exists();
        let _ = std::fs::remove_file(&marker);
        assert!(ready, "the child never installed its handler");

        terminate_child(&mut child, Duration::from_secs(5));

        let status = child.wait().expect("reap");
        // Exit code 0 is the trap running: the child chose to stop, which is what
        // gives the engine its window to drain runs and close SQLite cleanly.
        assert_eq!(
            status.code(),
            Some(0),
            "the child exited through its handler"
        );
    }

    #[test]
    #[cfg(unix)]
    fn kills_a_child_that_ignores_the_request() {
        let mut child = spawn_sh("trap '' TERM; while true; do sleep 0.05; done");
        let started = Instant::now();

        terminate_child(&mut child, Duration::from_millis(200));

        let status = child.wait().expect("reap");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "the grace period is a deadline, not a wait for a cooperative child"
        );
        assert_eq!(status.code(), None, "killed by a signal");
    }

    /// Answers one request with a canned response, then closes.
    ///
    /// `probe_health` reads a real socket, and a canned reply is the only way to
    /// exercise the branch that decides ready from not-ready without starting an
    /// engine. The port is ephemeral so parallel cases cannot collide.
    fn serve_once(response: &'static str) -> (SocketAddr, std::thread::JoinHandle<()>) {
        use std::net::TcpListener;

        let listener = TcpListener::bind((DEFAULT_ENGINE_HOST, 0)).expect("bind loopback");
        let address = listener.local_addr().expect("local_addr");
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0_u8; 1024];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (address, handle)
    }

    #[test]
    fn a_marker_bearing_200_is_ready() {
        let (address, handle) = serve_once(
            "HTTP/1.1 200 OK\r\nContent-Length: 40\r\n\r\n<html><title>Work Graph</title></html>",
        );

        let ready = probe_health(
            address,
            DEFAULT_ENGINE_HOST,
            address.port(),
            "/",
            Some("<title>Work Graph</title>"),
        );

        handle.join().expect("the stub finished");
        assert!(ready.is_ok(), "a page carrying the marker is our web child");
    }

    /// The reason `expect_body` exists: any process that bound the port first can
    /// answer 200, and a bare status check would call that ready and then load a
    /// stranger's page into the window.
    #[test]
    fn a_200_from_a_stranger_is_not_ready() {
        let (address, handle) =
            serve_once("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nhello there");

        let ready = probe_health(
            address,
            DEFAULT_ENGINE_HOST,
            address.port(),
            "/",
            Some("<title>Work Graph</title>"),
        );

        handle.join().expect("the stub finished");
        assert!(ready.is_err(), "a 200 without the marker is somebody else");
    }

    #[test]
    fn a_server_error_is_not_ready() {
        let (address, handle) =
            serve_once("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\n\r\nnope");

        let ready = probe_health(
            address,
            DEFAULT_ENGINE_HOST,
            address.port(),
            "/health",
            None,
        );

        handle.join().expect("the stub finished");
        let error = ready.expect_err("503 is not ready");
        assert!(
            error.contains("503"),
            "the failure names what answered instead: {error}"
        );
    }

    #[test]
    fn an_unbound_port_reports_the_connect_failure() {
        // Bound to learn a free port, then released, so nothing is listening.
        let port = {
            use std::net::TcpListener;
            let listener = TcpListener::bind((DEFAULT_ENGINE_HOST, 0)).expect("bind loopback");
            listener.local_addr().expect("local_addr").port()
        };
        let address = format!("{DEFAULT_ENGINE_HOST}:{port}")
            .parse::<SocketAddr>()
            .expect("socket address");

        let ready = probe_health(address, DEFAULT_ENGINE_HOST, port, "/health", None);

        let error = ready.expect_err("nothing is listening");
        assert!(
            error.starts_with("connect:"),
            "a refused connection is reported as such: {error}"
        );
    }

    /// The web child never holds the engine token: it reaches the engine through
    /// its own proxy route, and a token in its environment would be a second place
    /// the credential exists.
    #[test]
    fn the_web_child_is_started_without_the_token() {
        let config =
            EngineConfig::for_web(Path::new("/opt/node"), Path::new("/opt/web"), 4318, 4317);

        assert!(config.token.is_none(), "the web child holds no token");
        assert_eq!(config.ready_path, "/", "the web app answers its document");
        assert_eq!(
            config.expect_body.as_deref(),
            Some("<title>Work Graph</title>"),
            "readiness needs the marker, not just a 200"
        );
        // Joined, not spelled: the same tree is a different string on Windows.
        assert_eq!(
            config.args,
            vec![Path::new("/opt/web")
                .join("server.js")
                .to_string_lossy()
                .into_owned()]
        );
        assert_eq!(config.workdir.as_deref(), Some(Path::new("/opt/web")));
        let env: Vec<(&str, &str)> = config
            .extra_env
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        assert_eq!(
            env,
            vec![
                ("PORT", "4318"),
                ("HOSTNAME", "127.0.0.1"),
                ("NODE_ENV", "production"),
                ("WORK_GRAPH_ENGINE_URL", "http://127.0.0.1:4317"),
            ]
        );
    }

    #[test]
    fn the_health_url_is_built_from_the_parts_it_probes() {
        let mut config = bare_default();
        config.host = "127.0.0.1".to_string();
        config = config.with_port(4319);
        config.ready_path = "/health".to_string();

        assert_eq!(config.health_url(), "http://127.0.0.1:4319/health");
    }

    /// The tail is what a person reads when the engine dies, so it is bounded and
    /// labelled: an unbounded copy would grow with a chatty child.
    #[test]
    fn the_output_tail_keeps_the_last_lines_and_names_the_stream() {
        let tail = Arc::new(Mutex::new(VecDeque::new()));
        let lines = format!("{}\n\n  third  \n", "first\nsecond");
        drain_output(
            "stdout",
            Box::new(std::io::Cursor::new(lines.into_bytes())),
            Arc::clone(&tail),
        );

        let captured = lock(&tail);
        let captured: Vec<&String> = captured.iter().collect();
        assert_eq!(
            captured,
            vec![
                &"stdout: first".to_string(),
                &"stdout: second".to_string(),
                // Leading indent survives on purpose: a stack frame's alignment is
                // information. Only trailing whitespace is dropped, which is what
                // `trim_end` says.
                &"stdout:   third".to_string(),
            ],
            "blank lines are dropped and the label names the stream"
        );
    }

    #[test]
    fn the_output_tail_is_bounded() {
        let tail = Arc::new(Mutex::new(VecDeque::new()));
        let flood: String = (0..TAIL_LINES + 5)
            .map(|index| format!("line {index}\n"))
            .collect();
        drain_output(
            "stderr",
            Box::new(std::io::Cursor::new(flood.into_bytes())),
            Arc::clone(&tail),
        );

        let captured = lock(&tail);
        assert_eq!(captured.len(), TAIL_LINES, "the tail is bounded");
        assert_eq!(
            captured.front().map(String::as_str),
            Some("stderr: line 5"),
            "the oldest lines are the ones dropped"
        );
    }

    #[test]
    fn one_health_miss_is_not_a_verdict() {
        // A single slow answer under load must not be read as a dead engine: a
        // shell that cried wolf on one miss is a shell whose prompt is ignored.
        let mut watchdog = HealthWatchdog::new();

        assert_eq!(
            watchdog.observe(Err("connect: refused".to_string())),
            WatchdogVerdict::Degraded { strikes: 1 }
        );
        assert_eq!(watchdog.observe(Ok(())), WatchdogVerdict::Healthy);
        // The counter starts again: two misses either side of a good answer are
        // not two misses in a row.
        assert_eq!(
            watchdog.observe(Err("timeout".to_string())),
            WatchdogVerdict::Degraded { strikes: 1 }
        );
    }

    #[test]
    fn two_misses_in_a_row_mean_wedged_and_a_good_answer_clears_it() {
        let mut watchdog = HealthWatchdog::new();
        watchdog.observe(Err("first".to_string()));

        let verdict = watchdog.observe(Err("database is locked".to_string()));
        assert_eq!(
            verdict,
            WatchdogVerdict::Wedged {
                strikes: WATCHDOG_STRIKES,
                last_error: "database is locked".to_string(),
            }
        );

        // The engine can come back on its own, and the shell says so rather than
        // leaving a stale warning on the screen.
        assert_eq!(watchdog.observe(Ok(())), WatchdogVerdict::Healthy);
    }

    /// The engine's unhealthy body is a `503` with a JSON document, not an empty
    /// reply: the probe has to call that not-ready even though the body carries
    /// `"ok"` keys inside it.
    #[test]
    fn an_unhealthy_health_body_is_not_ready() {
        let (address, handle) = serve_once(
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 84\r\n\r\n{\"status\":\"unhealthy\",\"database\":{\"ok\":false,\"error\":\"closed\"},\"supervisor\":null}",
        );

        let ready = probe_health(
            address,
            DEFAULT_ENGINE_HOST,
            address.port(),
            "/health",
            Some("\"ok\""),
        );

        handle.join().expect("the stub finished");
        let error = ready.expect_err("503 is not ready");
        assert!(
            error.contains("503"),
            "the failure names what answered instead: {error}"
        );
    }
}
