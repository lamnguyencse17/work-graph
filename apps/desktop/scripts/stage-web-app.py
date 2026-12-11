#!/usr/bin/env python3
"""Make the staged web app self-contained, then prove it by running it isolated.

The Next standalone build under pnpm leaves `@swc/helpers` and friends out, because
in a checkout Node resolves them by walking up to the repository's `node_modules`.
Inside an `.app` there is nothing above `Contents/Resources` to walk up to, so the
child died with `Cannot find module '@swc/helpers/_/_interop_require_default'`.

This copies each missing module into the staged tree and reruns a throwaway copy in
`/tmp` — a directory with no `node_modules` above it — until the server answers.
"""

import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

# This script runs from a checkout at an unknown path: derive every location from
# it rather than naming one machine's directory. `scripts/` is three levels below
# the repository root.
REPO = Path(__file__).resolve().parents[3]
DESKTOP = REPO / "apps/desktop/src-tauri"
STAGED = DESKTOP / "web-resources/web/apps/web"
ISOLATED = Path(tempfile.gettempdir()) / "wg-web-isolated"
NODE_BIN = DESKTOP / "engine-resources/engine/node"
PORT = 4331


def copy_module(name: str) -> bool:
    # pnpm only materialises a package inside node_modules when something asks for it, so a
    # transitive dependency such as @swc/helpers may live solely in the content store.
    candidates = [REPO / "node_modules" / name, REPO / "apps/web/node_modules" / name]
    candidates += sorted((REPO / "node_modules" / ".pnpm").glob(f"*/node_modules/{name}"))
    for source in candidates:
        if source.exists():
            target = STAGED / "node_modules" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                shutil.rmtree(target)
            shutil.copytree(source.resolve(), target, symlinks=False)
            return True
    return False


def isolated_copy() -> None:
    if ISOLATED.exists():
        shutil.rmtree(ISOLATED)
    shutil.copytree(STAGED.parents[2], ISOLATED, symlinks=False)


def run_once() -> tuple[bool, str]:
    process = subprocess.Popen(
        [str(NODE_BIN), "server.js"],
        cwd=ISOLATED / "web" / "apps" / "web",
        env={
            "PORT": str(PORT),
            "HOSTNAME": "127.0.0.1",
            "NODE_ENV": "production",
        },
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    for _ in range(30):
        time.sleep(0.5)
        if process.poll() is not None:
            output = process.stdout.read() if process.stdout else ""
            return False, output
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/", timeout=2) as response:
                process.terminate()
                return response.status == 200, f"HTTP {response.status}"
        except Exception:
            continue
    process.terminate()
    return False, "did not answer within 15s"


def main() -> int:
    for attempt in range(1, 9):
        isolated_copy()
        ok, detail = run_once()
        if ok:
            print(f"attempt {attempt}: {detail} — self-contained")
            return 0
        match = re.search(r"Cannot find module '([^']+)'", detail)
        if not match:
            print(f"attempt {attempt}: failed for another reason\n{detail[:800]}")
            return 1
        name = match.group(1)
        # `@scope/pkg/path` -> `@scope/pkg`
        parts = name.split("/")
        package = "/".join(parts[:2]) if name.startswith("@") else parts[0]
        if not copy_module(package):
            print(f"attempt {attempt}: {package} is not in the repository either")
            return 1
        print(f"attempt {attempt}: copied {package}")
    print("still incomplete after 8 attempts")
    return 1


sys.exit(main())
