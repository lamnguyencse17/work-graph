import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The skills installed on this machine, read from disk so a person can pick one
 * per lane. A skill is a directory with a `SKILL.md` whose frontmatter names it;
 * the crawl never follows a symlink and never reads past the head of a file, so a
 * planted link or a huge document cannot turn this into a filesystem walk.
 */

export type SkillSource =
  "hermes" | "claude" | "agents" | "codex" | "gemini" | "project";

export interface SkillEntry {
  readonly name: string;
  readonly description: string;
  readonly source: SkillSource;
}

export interface SkillRoot {
  readonly source: SkillSource;
  readonly path: string;
}

/**
 * Where the skills on this machine live. Read-only; nothing here writes.
 *
 * The first two roots are the adapters' own. The rest are the shared conventions
 * a person's tooling already writes: `~/.agents/skills` is the vendor-neutral
 * location, and Codex and Gemini each keep their own tree. A project may also
 * carry skills beside its code in `.skills/`, which is why the project root is a
 * parameter rather than a guess: a crawl from the wrong directory silently
 * offers a different set.
 */
export function defaultSkillRoots(
  home: string = homedir(),
  projectRoot?: string,
): SkillRoot[] {
  const roots: SkillRoot[] = [
    { source: "hermes", path: join(home, ".hermes", "skills") },
    { source: "claude", path: join(home, ".claude", "skills") },
    { source: "agents", path: join(home, ".agents", "skills") },
    { source: "codex", path: join(home, ".codex", "skills") },
    { source: "gemini", path: join(home, ".gemini", "skills") },
  ];
  if (projectRoot !== undefined && projectRoot.trim() !== "") {
    roots.push({ source: "project", path: join(projectRoot, ".skills") });
  }
  return roots;
}

const SKILL_FILE = "SKILL.md";
/** category/name hides two levels below the root; a third is the ceiling. */
const MAX_DEPTH = 4;
const MAX_SKILLS = 500;
const MAX_SKILL_BYTES = 1024 * 1024;
const FRONTMATTER_LIMIT_BYTES = 16 * 1024;

interface Frontmatter {
  readonly name: string | null;
  readonly description: string | null;
}

/**
 * The two fields this crawl needs, read from the leading `---` block. A skill's
 * description often spans lines with a block scalar, so a `>`/`|` value collects
 * the indented lines under it; everything else is a one-line `key: value`.
 */
export function parseSkillFrontmatter(text: string): Frontmatter {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { name: null, description: null };
  const close = lines.findIndex(
    (line, index) => index > 0 && line.trim() === "---",
  );
  if (close === -1) return { name: null, description: null };

  const fields = new Map<string, string>();
  for (let index = 1; index < close; index += 1) {
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[index] ?? "");
    if (match === null) continue;
    const key = match[1] ?? "";
    const raw = (match[2] ?? "").trim();
    if (raw === ">" || raw === "|" || raw === ">-" || raw === "|-") {
      const collected: string[] = [];
      for (let next = index + 1; next < close; next += 1) {
        const line = lines[next] ?? "";
        if (line.trim() === "") break;
        collected.push(line.trim());
        index = next;
      }
      fields.set(key, collected.join(" "));
      continue;
    }
    fields.set(key, unquote(raw));
  }

  const name = fields.get("name")?.trim() ?? "";
  const description = fields.get("description")?.trim() ?? "";
  return {
    name: name === "" ? null : name,
    description: description === "" ? null : description,
  };
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/** The bounded head of a file, or null when it is not a regular file. */
function readHead(path: string): string | null {
  try {
    const stat = lstatSync(path);
    // A symlink's own stat is not followed here: an attack would plant one so the
    // crawl reads a file outside the skills tree.
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    // A skill document is prose; a multi-megabyte file is not one, and reading it
    // whole would let the crawl allocate whatever is on disk.
    if (stat.size > MAX_SKILL_BYTES) return null;
    const text = readFileSync(path, { encoding: "utf8" });
    return text.slice(0, FRONTMATTER_LIMIT_BYTES);
  } catch {
    return null;
  }
}

function isDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Every skill this install has, deduplicated by name within its source. One
 * root that is absent is not an error: an install with only one adapter has only
 * that adapter's skills, and the form shows what exists.
 */
export function crawlSkills(
  roots: readonly SkillRoot[] = defaultSkillRoots(),
): SkillEntry[] {
  const found: SkillEntry[] = [];
  const seen = new Set<string>();

  const walk = (root: SkillRoot, directory: string, depth: number): void => {
    if (depth > MAX_DEPTH || found.length >= MAX_SKILLS) return;
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch {
      return;
    }
    entries.sort();

    for (const entry of entries) {
      if (found.length >= MAX_SKILLS) return;
      const path = join(directory, entry);
      if (entry === SKILL_FILE) {
        const text = readHead(path);
        if (text === null) continue;
        const frontmatter = parseSkillFrontmatter(text);
        const name = frontmatter.name ?? directory.split(/[\\/]/).at(-1) ?? "";
        if (name === "") continue;
        const key = `${root.source}:${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({
          name,
          description: frontmatter.description ?? "",
          source: root.source,
        });
        continue;
      }
      if (isDirectory(path)) walk(root, path, depth + 1);
    }
  };

  for (const root of roots) walk(root, root.path, 1);
  return found.sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.source.localeCompare(right.source),
  );
}

/**
 * A short-lived crawl. The stage form asks for the catalog when it opens, and two
 * panels opening together should not walk the same tree twice; skills change when
 * a file is written, which a person can wait five seconds for.
 */
export function createSkillCatalog(
  roots: readonly SkillRoot[] | undefined = undefined,
  ttlMs = 5_000,
): () => readonly SkillEntry[] {
  let cached: { at: number; value: SkillEntry[] } | null = null;
  return () => {
    const now = Date.now();
    if (cached !== null && now - cached.at < ttlMs) return cached.value;
    const value = crawlSkills(roots);
    cached = { at: now, value };
    return value;
  };
}
