#!/usr/bin/env node
/**
 * The rules that lint cannot see.
 *
 * Each check here stands for a rule written in `AGENTS.md` or `SECURITY.md` that
 * no TypeScript rule can express: a dependency this project must never take, a
 * surface it must never touch, a credential file that must never be tracked, and
 * the two guarantees every mutating route owes. Run it with `pnpm invariants`.
 *
 * It reads the repository as text on purpose. A check that imported the engine
 * would only prove the code it imports, and the point is to catch a route or a
 * dependency that was added without either.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const failures = [];

function fail(rule, message) {
  failures.push({ rule, message });
}

function tracked() {
  return execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "");
}

const BANNED_DEPENDENCIES = ["pg", "redis", "ioredis", "next-auth", "kafkajs"];

// S4 in AI_GUARDRAILS.md: no database server, no broker, no auth users.
for (const path of tracked().filter((file) => file.endsWith("package.json"))) {
  const manifest = JSON.parse(readFileSync(join(root, path), "utf8"));
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (BANNED_DEPENDENCIES.includes(name)) {
        fail(
          "banned-dependency",
          `${path} depends on \`${name}\`. The canonical model is SQLite plus filesystem; a second datastore or an auth service is out of scope by rule.`,
        );
      }
    }
  }
}

// AGENTS.md: no direct Hermes Kanban database reads or writes, no board import.
const KANBAN = /\.hermes\/kanban/;
// Prose that states the ban is not a reference to the surface. The rule is about
// code paths, so the plan documents and the guardrails are read by people, not by
// the engine, and are skipped.
const PROSE = /^(docs\/|\.hermes\/plans\/)/;
for (const path of tracked()) {
  if (path.endsWith(".lock") || path.endsWith(".png")) continue;
  if (PROSE.test(path)) continue;
  // This file names the path in order to forbid it, so it is the one exemption.
  if (path === "scripts/check-invariants.mjs") continue;
  let text;
  try {
    text = readFileSync(join(root, path), "utf8");
  } catch {
    continue;
  }
  const line = text.split("\n").findIndex((row) => KANBAN.test(row));
  if (line !== -1) {
    fail(
      "kanban-reference",
      `${path}:${line + 1} names \`.hermes/kanban\`. Reading or writing that database is prohibited; this engine owns its own SQLite file.`,
    );
  }
}

// SECURITY.md: no secret in the repository, and never a tracked environment file.
for (const path of tracked()) {
  const name = path.split("/").pop() ?? path;
  if (name === ".env" || name.startsWith(".env.")) {
    if (name.endsWith(".example") || name.endsWith(".sample")) continue;
    fail(
      "tracked-environment-file",
      `${path} is tracked. Environment files carry secrets and stay untracked.`,
    );
  }
}

// SECURITY.md: every mutating route sits behind the request hook.
const serverPath = "apps/engine/src/http/server.ts";
const server = readFileSync(join(root, serverPath), "utf8");
if (!server.includes('app.addHook("onRequest"')) {
  fail(
    "missing-request-hook",
    `${serverPath} registers no \`onRequest\` hook. Origin validation and the bearer boundary are enforced there for every route.`,
  );
}
if (!server.includes("validateOrigin(")) {
  fail(
    "missing-origin-check",
    `${serverPath} never calls \`validateOrigin\`. Without it a page the person has open can post to the engine as them.`,
  );
}

// MUTATING is the set Fastify will run a body for; a GET that writes is caught by
// the review that asks why, not by this script.
const routeFiles = tracked().filter(
  (path) => path.startsWith("apps/engine/src/http/") && path.endsWith(".ts"),
);
const ROUTE = /app\.(post|put|patch|delete)\(\s*"([^"]+)"/g;
for (const path of routeFiles) {
  const text = readFileSync(join(root, path), "utf8");
  const offsets = [...text.matchAll(ROUTE)];
  offsets.forEach((match, index) => {
    const [whole, method, url] = match;
    const start = match.index ?? 0;
    const end = offsets[index + 1]?.index ?? text.length;
    const handler = text.slice(start + whole.length, end);
    const line = text.slice(0, start).split("\n").length;

    // The hook only sees `/api`; a mutating route outside it is unguarded.
    if (!url.startsWith("/api/") && url !== "/api") {
      fail(
        "unguarded-route",
        `${path}:${line} registers ${method.toUpperCase()} ${url}, which the \`onRequest\` hook skips because it guards \`/api\` only.`,
      );
    }

    // BP5/R8 in AI_GUARDRAILS.md: a body is untrusted input and is parsed, not
    // read. A route that never touches `request.body` owes nothing here — a
    // DELETE with no body is validated by its params.
    if (/request\.body/.test(handler)) {
      // A route may reach the body through a local, as `/api/runs/:id/commands`
      // does with `const body = request.body`, so the parse has to name the value
      // it parsed — `parseInput(schema, body)` counts, `parseInput(schema,
      // request.params)` does not.
      const aliases = ["request.body"];
      for (const alias of handler.matchAll(
        /(?:const|let)\s+(\w+)\s*=\s*request\.body/g,
      )) {
        aliases.push(alias[1]);
      }
      if (!aliases.some((alias) => parseCovers(handler, alias))) {
        fail(
          "unvalidated-route",
          `${path}:${line} registers ${method.toUpperCase()} ${url} and reads its body (${aliases.join(", ")}) without parsing it against a schema.`,
        );
      }
    }
  });
}

/**
 * True when some parse call in `handler` carries `alias`.
 *
 * The call is bounded by its own parentheses rather than a fixed window: a parse
 * of `request.params` is followed on the next line by a read of `request.body`,
 * and a window wide enough to find the body would call that a parse.
 */
function parseCovers(handler, alias) {
  for (const marker of ["parseInput(", ".parse(", ".safeParse("]) {
    for (
      let at = handler.indexOf(marker);
      at !== -1;
      at = handler.indexOf(marker, at + marker.length)
    ) {
      const open = at + marker.length - 1;
      let depth = 0;
      for (let index = open; index < handler.length; index += 1) {
        if (handler[index] === "(") depth += 1;
        if (handler[index] === ")") depth -= 1;
        if (depth === 0) {
          if (handler.slice(open, index + 1).includes(alias)) return true;
          break;
        }
      }
    }
  }
  return false;
}

if (failures.length > 0) {
  for (const { rule, message } of failures) {
    process.stderr.write(`✖ ${rule}: ${message}\n`);
  }
  process.stderr.write(
    `\n${failures.length} invariant${failures.length === 1 ? "" : "s"} broken.\n`,
  );
  process.exit(1);
}

process.stdout.write(
  `✓ invariants: ${routeFiles.length} route files, no banned dependency, no Kanban reference, no tracked environment file, every mutating route parsed.\n`,
);
