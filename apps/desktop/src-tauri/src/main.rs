//! Work Graph desktop shell (Phase 9, optional).
//!
//! What it does: opens one native window, starts the local engine as a child
//! process, waits for it to become healthy, loads the local web UI, and kills
//! the engine when the window closes.
//!
//! What it does not do: own the graph, change any engine or web contract, store
//! secrets, or serve the UI itself.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine_lifecycle;

use std::sync::Arc;

use engine_lifecycle::{EngineConfig, EngineSupervisor};
use tauri::{Manager, RunEvent, WindowEvent};

/**
 * A port nothing is listening on, asked of the operating system.
 *
 * The bundle used to pin 4317 and 4318. On a machine where a development engine, an
 * end-to-end run, or another copy of the app already held 4317, the shell silently talked
 * to that stranger: the window opened, showed its boards, and every write went somewhere
 * else. An ephemeral port cannot be held by a process that started before this one.
 */
fn two_free_ports() -> (u16, u16) {
    // Both listeners are held at once, so the two answers cannot be the same port:
    // asking twice releases the first before asking again.
    let first =
        std::net::TcpListener::bind(("127.0.0.1", 0)).expect("a loopback port must be available");
    let first_port = first
        .local_addr()
        .expect("a bound listener has an address")
        .port();
    loop {
        let second = std::net::TcpListener::bind(("127.0.0.1", 0))
            .expect("a loopback port must be available");
        let second_port = second
            .local_addr()
            .expect("a bound listener has an address")
            .port();
        if second_port != first_port {
            drop(second);
            drop(first);
            return (first_port, second_port);
        }
    }
}

/// The web app's supervisor, kept as its own type so both children can be managed
/// without a child being mistaken for the engine.
struct WebSupervisor(Arc<EngineSupervisor>);

/**
 * Whether the web app on `port` is this app's web app.
 *
 * A successful TCP connect answers "something is listening", which is how a window ended
 * up showing another local server's page. The document's own title is the check.
 */
fn web_answers(port: u16) -> bool {
    use std::io::{Read, Write};

    let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) =
        std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_millis(500))
    else {
        return false;
    };
    let timeout = Some(std::time::Duration::from_millis(500));
    let _ = stream.set_read_timeout(timeout);
    let _ = stream.set_write_timeout(timeout);
    let request = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = String::new();
    let _ = stream.take(65_536).read_to_string(&mut response);
    response.contains("<title>Work Graph</title>")
}

fn web_url(port: u16) -> tauri::Url {
    let raw = match std::env::var("WORK_GRAPH_WEB_URL") {
        Ok(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => format!("http://127.0.0.1:{port}"),
    };

    tauri::Url::parse(&raw).unwrap_or_else(|error| {
        // The fallback is the port this launch actually gave the web child, never the
        // development default: falling back to 4318 would point the window at whatever
        // else happens to be listening there.
        let fallback = format!("http://127.0.0.1:{port}");
        eprintln!(
            "work-graph-desktop: WORK_GRAPH_WEB_URL {raw:?} is invalid ({error}); using {fallback}"
        );
        tauri::Url::parse(&fallback).expect("the built-in web URL must parse")
    })
}

fn main() {
    // The app starts without a credential: a local single-user tool that refuses to
    // launch until someone invents a password is a tool that does not launch.
    let mut config = match EngineConfig::from_env() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("work-graph-desktop: refusing to start: {error}");
            std::process::exit(2);
        }
    };

    // The bundle exists to run work, so its adapters are on. An adapter whose CLI is
    // absent refuses the run with the binary it looked for, which is a better answer than
    // a platform that silently disappears from the ones a board may name.
    config = config
        .with_env("WORK_GRAPH_HERMES_ENABLED", "1")
        .with_env("WORK_GRAPH_CLAUDE_ENABLED", "1")
        // The ceiling the bundle starts its profiles under: the groups a profile saved
        // in this app can ask for, plus the two a lane grants. `file` and `web` come
        // from the filesystem scope and the network switch; `terminal` is there because
        // reading a ticket or a repo needs the CLI the person already has installed
        // (acli, gh); `browser` and `skills` are what a column's own browser and skill
        // access resolve to, so a lane grant is not refused for a ceiling the bundle
        // never offered. A profile or lane that grants nothing gets nothing — the
        // ceiling only bounds, it never grants. `delegation` stays out until an
        // operator raises it.
        .with_env(
            "WORK_GRAPH_HERMES_TOOLSETS",
            "file,web,browser,skills,terminal",
        )
        // A review reads a ticket and the codebase it touches; five minutes is a
        // tool-call round trip, not a review. The engine still kills a wedged child.
        .with_env("WORK_GRAPH_HERMES_RUN_BUDGET_SECONDS", "1800")
        // A turn is one tool call, and a review of a real epic reads a ticket, two
        // repos and their tests: run 8 spent eighty calls and was still verifying.
        // The wall-clock budget is the backstop that protects the machine, so the
        // turn count stays generous.
        .with_env("WORK_GRAPH_HERMES_MAX_TURNS", "200");

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            let window = app
                .get_webview_window("main")
                .ok_or("the main window declared in tauri.conf.json is missing")?;

            // Two ports of the operating system's choosing, taken before either child
            // starts, so neither can end up behind a process that was already running.
            let (engine_port, web_port) = two_free_ports();

            // Boards, runs and events belong to the person, not to an installed file. The
            // engine used to resolve its data root beside itself, which is inside the
            // bundle: a signature makes that read-only and an update replaces it wholesale,
            // so every board would go with it.
            let data_root = app
                .path()
                .app_data_dir()
                .map(|directory| directory.join("engine"))
                .unwrap_or_else(|_| {
                    // The fallback is only reached when the platform's own app-data
                    // directory is unavailable, so it names no platform's layout: a
                    // hidden directory under the profile, whichever the OS calls home.
                    let home = std::env::var("HOME")
                        .or_else(|_| std::env::var("USERPROFILE"))
                        .unwrap_or_default();
                    std::path::PathBuf::from(home)
                        .join(".work-graph")
                        .join("engine")
                });
            if let Err(error) = std::fs::create_dir_all(&data_root) {
                eprintln!(
                    "work-graph-desktop: could not create the data directory {}: {error}",
                    data_root.display()
                );
            }

            // The engine's CORS origin is the web app's origin, and both moved.
            config = config
                .with_port(engine_port)
                .with_env("WORK_GRAPH_WEB_PORT", &web_port.to_string())
                .with_env("WORK_GRAPH_DATA_ROOT", &data_root.to_string_lossy());

            // The window is navigated once the web app answers, not before: loading
            // an origin with nothing behind it produces a blank page that reads as a
            // broken install, which is exactly how it was reported.
            let url = web_url(web_port);
            let window_for_web = window.clone();
            let url_for_web = url.clone();
            std::thread::spawn(move || {
                for _ in 0..150 {
                    if web_answers(web_port) {
                        if let Err(error) = window_for_web.navigate(url_for_web.clone()) {
                            eprintln!("work-graph-desktop: could not load {url_for_web}: {error}");
                        }
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
                eprintln!(
                    "work-graph-desktop: the web app did not answer on 127.0.0.1:{web_port}; the window stays blank"
                );
            });

            if let Ok(resources) = app.path().resource_dir() {
                // Tauri keeps the resource tree relative to `src-tauri`, so the engine
                // lands under `engine-resources/engine`, not at the Resources root.
                config.use_bundle_resources(&resources.join("engine-resources").join("engine"));
            }
            let supervisor = Arc::new(EngineSupervisor::new(app.handle().clone(), config));
            supervisor.start();
            app.manage(supervisor);

            if let Ok(resources) = app.path().resource_dir() {
                let engine_root = resources.join("engine-resources").join("engine");
                // Next's monorepo standalone output keeps the workspace shape, so the server
                // lives under `apps/web` and resolves dependencies two levels up.
                let web_root = resources
                    .join("web-resources")
                    .join("web")
                    .join("apps")
                    .join("web");
                let web = EngineConfig::for_web(
                    &engine_root.join("node"),
                    &web_root,
                    web_port,
                    engine_port,
                );
                let web = Arc::new(EngineSupervisor::new(app.handle().clone(), web));
                web.start();
                app.manage(WebSupervisor(web));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                if let Some(supervisor) = window.app_handle().try_state::<Arc<EngineSupervisor>>() {
                    supervisor.shutdown();
                }
                if let Some(web) = window.app_handle().try_state::<WebSupervisor>() {
                    web.0.shutdown();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build the Work Graph desktop shell");

    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            // Both children, not just the engine: quitting with ⌘Q never raises
            // CloseRequested, and a web child left behind keeps its port and its process.
            if let Some(supervisor) = handle.try_state::<Arc<EngineSupervisor>>() {
                supervisor.shutdown();
            }
            if let Some(web) = handle.try_state::<WebSupervisor>() {
                web.0.shutdown();
            }
        }
    });
}
