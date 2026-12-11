#!/usr/bin/env bash
# Refresh the engine the .app carries: its bundle and its migrations.
#
# The engine is bundled, not installed, so nothing else refreshes these two. Twice now a
# rebuilt app shipped a stale copy — once a stale engine.mjs, once migrations that stopped
# at 0004 while the code expected 0005 — and both looked like application bugs at runtime.
# Run this before `cargo tauri build`.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$here/../.." && pwd)"
dest="$here/src-tauri/engine-resources/engine"

cd "$repo"
pnpm --filter @work-graph/engine build

rm -rf "$dest/engine.mjs" "$dest/migrations"
cp "$repo/apps/engine/dist/server.bundle.mjs" "$dest/engine.mjs"
cp -R "$repo/apps/engine/dist/migrations" "$dest/migrations"

echo "engine staged: $(wc -c < "$dest/engine.mjs") bytes, $(ls "$dest/migrations"/*.sql | wc -l | tr -d ' ') migrations"
