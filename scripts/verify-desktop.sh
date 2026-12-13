#!/usr/bin/env bash
# The gate for the desktop shell.
#
# `pnpm check` sees the JS packages only, so a packaging regression — a relative
# engine path, a module the bundle cannot resolve, a shell that never becomes
# healthy — landed silently and was found by opening the app. This script is the
# gate that would have caught it.
#
#   bash scripts/verify-desktop.sh              # cargo check + fmt
#   bash scripts/verify-desktop.sh --build      # also rebuild the .app
#   bash scripts/verify-desktop.sh --build --launch
#   bash scripts/verify-desktop.sh --launch --force
#
# --launch needs a bundle that is already built. --force quits an app that is
# already running; without it the script refuses rather than kill your window.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT/apps/desktop/src-tauri/Cargo.toml"
BUNDLE="$ROOT/apps/desktop/src-tauri/target/release/bundle/macos/Work Graph.app"
APP_BIN="work-graph-desktop"

BUILD=0
LAUNCH=0
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --build) BUILD=1 ;;
    --launch) LAUNCH=1 ;;
    --force) FORCE=1 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

if [ "$FORCE" = 1 ] && [ "$LAUNCH" = 0 ]; then
  echo "--force only means something with --launch" >&2
  exit 2
fi

step() { printf '\n== %s\n' "$1"; }
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

step "cargo check"
cargo check --quiet --manifest-path "$MANIFEST"

step "cargo fmt --check"
# `cargo fmt` needs the crate root as its working directory.
(cd "$(dirname "$MANIFEST")" && cargo fmt --check)

step "cargo clippy"
# A clippy warning is a failure: this gate is the only place the shell's Rust is
# read for correctness, and a warning accepted here is a warning nobody reads.
(cd "$(dirname "$MANIFEST")" && cargo clippy --quiet --all-targets -- -D warnings)

step "cargo test"
(cd "$(dirname "$MANIFEST")" && cargo test --quiet)

if [ "$BUILD" = 1 ]; then
  step "stage the engine"
  bash "$ROOT/apps/desktop/scripts/stage-engine.sh"

  step "build the web app"
  pnpm --filter @work-graph/web build

  step "stage the web app"
  WEB="$ROOT/apps/desktop/src-tauri/web-resources/web"
  rm -rf "$WEB"
  mkdir -p "$(dirname "$WEB")"
  cp -R "$ROOT/apps/web/.next/standalone" "$WEB"
  cp -R "$ROOT/apps/web/.next/static" "$WEB/apps/web/.next/static"
  if [ -d "$ROOT/apps/web/public" ]; then
    cp -R "$ROOT/apps/web/public" "$WEB/apps/web/public"
  fi
  python3 "$ROOT/apps/desktop/scripts/stage-web-app.py"

  step "bundle the app"
  (cd "$(dirname "$MANIFEST")" && cargo tauri build --bundles app)
fi

if [ "$LAUNCH" = 0 ]; then
  step "done"
  echo "shell type-checks and formats. Pass --build --launch to prove the bundle opens."
  exit 0
fi

[ -d "$BUNDLE" ] || fail "no bundle at $BUNDLE — run with --build first"
if [ "$BUILD" = 0 ]; then
  # A stale bundle launches old code and passes; say so instead of pretending.
  NEWEST_COMMIT="$(git -C "$ROOT" log -1 --format=%ct)"
  BUNDLE_MTIME="$(stat -f %m "$BUNDLE" 2>/dev/null || stat -c %Y "$BUNDLE")"
  if [ "$BUNDLE_MTIME" -lt "$NEWEST_COMMIT" ]; then
    echo "NOTE: this bundle predates the newest commit; --build would test current code." >&2
  fi
fi

if pgrep -f "MacOS/$APP_BIN" >/dev/null 2>&1; then
  if [ "$FORCE" = 1 ]; then
    step "quitting the running app (--force)"
    pkill -f "MacOS/$APP_BIN" || true
    for _ in $(seq 1 20); do
      pgrep -f "MacOS/$APP_BIN" >/dev/null 2>&1 || break
      sleep 0.5
    done
    pgrep -f "MacOS/$APP_BIN" >/dev/null 2>&1 && fail "the running app did not quit"
    sleep 1
  else
    fail "the app is already running; pass --force to quit it first"
  fi
fi

APP_PID=""
# Installed before the launch: every exit path after `open` ends this process's app,
# and only the one it started.
cleanup() {
  if [ -n "$APP_PID" ]; then
    # The engine is the shell's child, and a terminated shell does not always take it
    # down: end the children first, so repeated runs cannot leave listeners behind.
    for child in $(ps -ax -o pid,ppid | awk -v p="$APP_PID" '$2==p {print $1}'); do
      kill "$child" >/dev/null 2>&1 || true
    done
    kill "$APP_PID" >/dev/null 2>&1 || true
    wait "$APP_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

step "launch the bundle"
open "$BUNDLE"

for _ in $(seq 1 60); do
  APP_PID="$(pgrep -f "MacOS/$APP_BIN" | head -1 || true)"
  [ -n "$APP_PID" ] && break
  sleep 0.5
done
[ -n "$APP_PID" ] || fail "the bundle launched no process"

step "wait for the engine to answer, and the window's origin to reach it"
# The shell picks ephemeral ports, so the ports are read from its children rather
# than assumed. Health answers outside the /api auth hook, so no token is needed.
HEALTH_PORT=""
WEB_PORT=""
for _ in $(seq 1 120); do
  # lsof's first line is its header, and its last field can be "(LISTEN)", so the
  # address is found by scanning fields rather than by position.
  PORTS="$(ps -ax -o pid,ppid | awk -v p="$APP_PID" '$2==p {print $1}' |
    while read -r child; do
      lsof -nP -iTCP -sTCP:LISTEN -a -p "$child" 2>/dev/null || true
    done | awk 'NR > 1 { for (i = NF; i > 0; i--) if ($i ~ /:[0-9]+$/) { sub(/.*:/, "", $i); print $i; break } }' |
    sort -u)"

  for port in $PORTS; do
    if [ -z "$HEALTH_PORT" ]; then
      BODY="$(curl -fsS --max-time 2 "http://127.0.0.1:$port/health" 2>/dev/null || true)"
      case "$BODY" in
        *'"status":"ok"'*) HEALTH_PORT="$port" ;;
      esac
    fi
    if [ -z "$WEB_PORT" ]; then
      # Prove the whole path, not just that HTML is served: the window's origin must
      # reach the engine through the web app's own proxy, which is what a wrong base
      # URL or a missing client module takes out.
      PAGE="$(curl -fsS --max-time 5 "http://127.0.0.1:$port/" 2>/dev/null || true)"
      case "$PAGE" in
        *"<title>Work Graph</title>"*)
          if curl -fsS --max-time 5 \
            "http://127.0.0.1:$port/api/engine/boards" 2>/dev/null | grep -q '"boards"'; then
            WEB_PORT="$port"
          fi
          ;;
      esac
    fi
  done

  [ -n "$HEALTH_PORT" ] && [ -n "$WEB_PORT" ] && break
  sleep 1
done

[ -n "$HEALTH_PORT" ] || fail "no child answered /health with status ok"
[ -n "$WEB_PORT" ] ||
  fail "no child served the app and answered /api/engine/boards through its proxy"

printf 'engine healthy on 127.0.0.1:%s\nweb serving and proxying on 127.0.0.1:%s\n' \
  "$HEALTH_PORT" "$WEB_PORT"

step "done"
echo "the bundle launches, its engine answers, and its window's origin reaches that engine."
