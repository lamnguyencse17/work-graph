#!/usr/bin/env node
/**
 * Walks `docs/ux-acceptance.md` and records what actually passed.
 *
 * The map's own rule is that a criterion is proved by a named case, not by prose. This
 * script holds it to that: it reads each row, resolves the file the row cites (including
 * "same file"), runs exactly those cases, and writes `docs/ux-acceptance-walk.md` with the
 * revision and the verdict. A citation that no longer names a real case is reported as a
 * gap rather than passing silently, which is the failure mode that lets a criterion list
 * drift into fiction.
 *
 *   pnpm walk:ux        # exit 1 when any criterion is not proved
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAP = join(REPO, "docs/ux-acceptance.md");
const RECORD = join(REPO, "docs/ux-acceptance-walk.md");
// A spec the live config owns (`testMatch: live-*.spec.ts`). Starting it costs a real
// CLI turn, so the walk names it rather than running it.
const LIVE_SPEC = /(^|\/)live-[^/]*\.spec\.ts$/;

const SECTION = /^## (.+)$/;
const SEPARATOR = /^\|[\s:-]+\|[\s:-]+\|$/;

function parseRows(text) {
  const rows = [];
  let section = "";
  let lastFile = null;
  // Split on either ending: a Windows checkout hands this file CRLF, and a
  // trailing carriage return is enough to make a separator row look like content.
  for (const line of text.split(/\r?\n/)) {
    const heading = SECTION.exec(line);
    if (heading !== null) {
      section = heading[1];
      continue;
    }
    if (!line.startsWith("|") || SEPARATOR.test(line)) continue;
    const cells = line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.length !== 2) continue;
    const [criterion, proof] = cells;
    if (criterion === "Criterion" || proof === "Proved by") continue;

    const cited = [...proof.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    const names = [...proof.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    let files = cited.filter(
      (entry) =>
        entry.includes("/") || entry.endsWith(".tsx") || entry.endsWith(".ts"),
    );
    if (
      proof.includes("same file") &&
      files.length === 0 &&
      lastFile !== null
    ) {
      files = [lastFile];
    }
    files = files.map((file) =>
      file.includes("/") ? file : `apps/web/test/${file}`,
    );
    if (files.length > 0) lastFile = files[0];
    rows.push({ section, criterion, proof, files, names });
  }
  return rows;
}

/** A path as the acceptance map writes it: relative to the repository, POSIX. */
function repoRelative(path) {
  return relative(REPO, path).split("\\").join("/");
}

function git(args) {
  return execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
}

/**
 * Runs pnpm and returns its stdout.
 *
 * pnpm is a shell script on POSIX and a batch shim on Windows, and Node refuses to
 * spawn the shim without a shell: the command processor runs it instead, with every
 * argument quoted so a Windows temp path survives the trip.
 */
function pnpm(args, options) {
  if (process.platform !== "win32") {
    return execFileSync("pnpm", args, options);
  }
  const line = ["pnpm", ...args]
    .map((argument) =>
      /[\s"]/.test(argument) ? `"${argument.replaceAll('"', '""')}"` : argument,
    )
    .join(" ");
  return execFileSync(
    process.env.ComSpec ?? "cmd.exe",
    ["/d", "/s", "/c", line],
    options,
  );
}

function vitestResults(files) {
  const out = join(mkdtempSync(join(tmpdir(), "wg-ux-")), "vitest.json");
  try {
    pnpm(
      [
        "exec",
        "vitest",
        "run",
        ...files,
        "--reporter=json",
        `--outputFile=${out}`,
      ],
      { cwd: REPO, encoding: "utf8", stdio: "pipe" },
    );
  } catch {
    // A failing suite still writes its report; the verdicts are read from the file.
  }
  const report = JSON.parse(readFileSync(out, "utf8"));
  const byName = new Map();
  const ranFiles = new Set();
  for (const file of report.testResults ?? []) {
    // The report names files by absolute path, in the platform's own separators.
    // Both are folded to a repo-relative POSIX path, which is how the map cites
    // them, so a Windows run matches the same rows a macOS run does.
    const relative = repoRelative(file.name);
    if ((file.assertionResults ?? []).length > 0) ranFiles.add(relative);
    for (const assertion of file.assertionResults ?? []) {
      byName.set(`${relative}::${assertion.title}`, assertion.status);
    }
  }
  return { byName, ranFiles };
}

function playwrightResults(specs) {
  // The harness's own preflight first: Playwright refuses to start when a crashed run
  // left its engine on the port, and it checks the URL before running any command.
  try {
    execFileSync("node", ["e2e/release-ports.mjs"], {
      cwd: join(REPO, "apps/web"),
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch {
    // A port held by something that is not this repository is reported by Playwright.
  }

  let stdout;
  try {
    stdout = pnpm(["exec", "playwright", "test", ...specs, "--reporter=json"], {
      cwd: join(REPO, "apps/web"),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    // A red run still prints its report; the verdicts are read from stdout.
    stdout = String(error.stdout ?? "");
  }
  try {
    // `next dev` rewrites `next-env.d.ts`; the suite restores it and so does this walk.
    execFileSync("node", ["e2e/restore-generated.mjs"], {
      cwd: join(REPO, "apps/web"),
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch {
    // Nothing to restore.
  }

  if (stdout === undefined || stdout.trim() === "") {
    return { byName: new Map(), ranFiles: new Set() };
  }

  const byName = new Map();
  const ranFiles = new Set();
  const walk = (suite) => {
    // Suite files are reported relative to the Playwright test directory (`e2e`).
    const file =
      typeof suite.file === "string"
        ? `apps/web/e2e/${suite.file.replace(/\\/g, "/")}`
        : null;
    if (file !== null) ranFiles.add(file);
    for (const spec of suite.specs ?? []) {
      const statuses = (spec.tests ?? []).flatMap((test) =>
        (test.results ?? []).map((result) => result.status),
      );
      if (file === null) continue;
      byName.set(
        `${file}::${spec.title}`,
        statuses.length === 0
          ? "skipped"
          : statuses.every((status) => status === "passed")
            ? "passed"
            : "failed",
      );
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  // The engine's seed prints its own line before the report, so the JSON is located
  // rather than assumed to start at byte zero.
  const report = parseReport(stdout);
  if (report === null) return { byName, ranFiles };
  for (const suite of report.suites ?? []) walk(suite);
  return { byName, ranFiles };
}

/** The report object in a stream that may carry other lines before it. */
function parseReport(stdout) {
  for (
    let index = stdout.indexOf("{");
    index !== -1;
    index = stdout.indexOf("{", index + 1)
  ) {
    try {
      return JSON.parse(stdout.slice(index));
    } catch {
      // Not the report; keep looking.
    }
  }
  return null;
}

function main() {
  const rows = parseRows(readFileSync(MAP, "utf8"));
  const missingFiles = [];
  for (const row of rows) {
    for (const file of row.files) {
      if (!existsSync(join(REPO, file))) {
        missingFiles.push(`${file} (${row.criterion.slice(0, 60)})`);
      }
    }
  }

  const vitestFiles = [...new Set(rows.flatMap((row) => row.files))].filter(
    (file) => file.endsWith(".test.ts") || file.endsWith(".test.tsx"),
  );
  const specFiles = [...new Set(rows.flatMap((row) => row.files))].filter(
    (file) => file.endsWith(".spec.ts"),
  );

  const vitest =
    vitestFiles.length > 0
      ? vitestResults(vitestFiles)
      : { byName: new Map(), ranFiles: new Set() };
  const playwright =
    specFiles.length > 0
      ? playwrightResults(
          specFiles.map((file) => file.replace(/^apps\/web\//, "")),
        )
      : { byName: new Map(), ranFiles: new Set() };
  const ranFiles = new Set([...vitest.ranFiles, ...playwright.ranFiles]);

  const verdicts = rows.map((row) => {
    if (row.files.length === 0) {
      return { row, verdict: "no citation", detail: "the row names no case" };
    }
    const absent = row.files.filter((file) => !existsSync(join(REPO, file)));
    if (absent.length > 0) {
      return {
        row,
        verdict: "missing",
        detail: `${absent.join(", ")} does not exist`,
      };
    }
    if (row.files.every((file) => LIVE_SPEC.test(file))) {
      return {
        row,
        verdict: "live",
        detail: `${row.files.join(", ")} runs under \`pnpm live:dialog\``,
      };
    }
    if (row.names.length === 0) {
      // A file-level citation: the criterion rests on the file's own suite, so the
      // verdict is whether that suite ran at all in this walk.
      const ran = row.files.filter((file) => ranFiles.has(file));
      if (ran.length === row.files.length) {
        return { row, verdict: "file-level", detail: ran.join(", ") };
      }
      return {
        row,
        verdict: "unproven",
        detail: `no case from ${row.files.join(", ")} ran in this walk`,
      };
    }
    // A case is looked up under the file the row cites: two suites can name a case the
    // same way, and matching by title alone would pass a row whose own file lost it.
    const lookup = (name) => {
      for (const file of row.files) {
        const status =
          vitest.byName.get(`${file}::${name}`) ??
          playwright.byName.get(`${file}::${name}`);
        if (status !== undefined) return status;
      }
      return undefined;
    };
    const statuses = row.names.map((name) => ({ name, status: lookup(name) }));
    const unknown = statuses.filter((entry) => entry.status === undefined);
    if (unknown.length > 0) {
      return {
        row,
        verdict: "missing",
        detail: `no case named ${unknown.map((entry) => `"${entry.name}"`).join(", ")}`,
      };
    }
    const failed = statuses.filter((entry) => entry.status !== "passed");
    if (failed.length > 0) {
      return {
        row,
        verdict: "failed",
        detail: failed
          .map((entry) => `"${entry.name}" ${entry.status}`)
          .join(", "),
      };
    }
    return {
      row,
      verdict: "pass",
      detail: statuses.map((entry) => entry.name).join(", "),
    };
  });

  const head = git(["rev-parse", "--short", "HEAD"]);
  const counts = verdicts.reduce((into, entry) => {
    into[entry.verdict] = (into[entry.verdict] ?? 0) + 1;
    return into;
  }, {});

  const lines = [
    "# UX acceptance walk",
    "",
    `Recorded by \`pnpm walk:ux\` at \`${head}\` on ${new Date().toISOString()}.`,
    "",
    "Each row below is a criterion from `docs/ux-acceptance.md` and the verdict the cited",
    "case produced in this run. `pass` means the named case ran and passed; `missing` means",
    "the citation no longer names a case that exists, which is a gap in the map rather than",
    "in the product; `file-level` means the row cites a file rather than a case; `live`",
    "means the row's case runs only under `pnpm live:dialog`, which starts a real CLI",
    "turn, so this walk did not execute it.",
    "",
    `Verdicts: ${Object.entries(counts)
      .map(([verdict, count]) => `${count} ${verdict}`)
      .join(", ")}.`,
    "",
    "| Section | Criterion | Verdict | Evidence |",
    "| ------- | --------- | ------- | -------- |",
    ...verdicts.map(
      (entry) =>
        `| ${entry.row.section} | ${entry.row.criterion} | ${entry.verdict} | ${entry.detail.replace(/\|/g, "\\|")} |`,
    ),
    "",
    "## Citations that need attention",
    "",
    ...(verdicts.filter(
      (entry) =>
        entry.verdict !== "pass" &&
        entry.verdict !== "file-level" &&
        entry.verdict !== "live",
    ).length === 0
      ? [
          "None: every criterion cites a case that ran and passed, or a live case",
          "that runs under `pnpm live:dialog`.",
        ]
      : verdicts
          .filter(
            (entry) =>
              entry.verdict !== "pass" &&
              entry.verdict !== "file-level" &&
              entry.verdict !== "live",
          )
          .map(
            (entry) =>
              `- **${entry.row.criterion}** — ${entry.verdict}: ${entry.detail}.`,
          )),
    "",
    ...(missingFiles.length === 0
      ? []
      : [
          "## Files the map names that do not exist",
          "",
          ...missingFiles.map((file) => `- ${file}`),
          "",
        ]),
  ];
  writeFileSync(RECORD, lines.join("\n"));

  console.log(`walk:ux wrote ${repoRelative(RECORD)} at ${head}`);
  for (const [verdict, count] of Object.entries(counts)) {
    console.log(`  ${count} ${verdict}`);
  }
  const unproven = verdicts.filter(
    (entry) =>
      entry.verdict !== "pass" &&
      entry.verdict !== "file-level" &&
      entry.verdict !== "live",
  );
  if (unproven.length > 0) {
    console.error(`walk:ux: ${unproven.length} criterion not proved`);
    process.exitCode = 1;
  }
}

main();
