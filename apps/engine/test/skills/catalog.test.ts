import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createSkillCatalog,
  crawlSkills,
  defaultSkillRoots,
  parseSkillFrontmatter,
  type SkillRoot,
} from "../../src/skills/catalog";
import { linkDirectory } from "../support/symlink";

let directory: string;
let skillsRoot: string;
let claudeRoot: string;

function writeSkill(root: string, path: string, contents: string): void {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, contents);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-skills-"));
  skillsRoot = join(directory, "hermes");
  claudeRoot = join(directory, "claude");
  mkdirSync(skillsRoot, { recursive: true });
  mkdirSync(claudeRoot, { recursive: true });
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("parseSkillFrontmatter", () => {
  it("reads the name and description from the leading block", () => {
    expect(
      parseSkillFrontmatter(
        [
          "---",
          "name: humanizer",
          'description: "Cut AI tells."',
          "---",
          "# Body",
        ].join("\n"),
      ),
    ).toEqual({ name: "humanizer", description: "Cut AI tells." });
  });

  it("collects a block-scalar description across its indented lines", () => {
    expect(
      parseSkillFrontmatter(
        [
          "---",
          "name: review",
          "description: >",
          "  Long form.",
          "  Two lines.",
          "---",
        ].join("\n"),
      ),
    ).toEqual({ name: "review", description: "Long form. Two lines." });
  });

  it("reports nothing for a file with no frontmatter block", () => {
    expect(parseSkillFrontmatter("# Just a document")).toEqual({
      name: null,
      description: null,
    });
  });
});

describe("crawlSkills", () => {
  it("reads a skill nested under a category", () => {
    writeSkill(
      skillsRoot,
      "software-development/work-graph-implementation/SKILL.md",
      [
        "---",
        "name: work-graph-implementation",
        "description: Implement in this repo.",
        "---",
      ].join("\n"),
    );

    expect(crawlSkills([{ source: "hermes", path: skillsRoot }])).toEqual([
      {
        name: "work-graph-implementation",
        description: "Implement in this repo.",
        source: "hermes",
      },
    ]);
  });

  it("falls back to the directory name when the frontmatter names nothing", () => {
    writeSkill(
      claudeRoot,
      "humanizer/SKILL.md",
      ["---", "description: Cut AI tells.", "---"].join("\n"),
    );

    expect(crawlSkills([{ source: "claude", path: claudeRoot }])).toEqual([
      { name: "humanizer", description: "Cut AI tells.", source: "claude" },
    ]);
  });

  it("labels the same skill separately for each root that carries it", () => {
    const body = [
      "---",
      "name: humanizer",
      "description: Same file.",
      "---",
    ].join("\n");
    writeSkill(skillsRoot, "humanizer/SKILL.md", body);
    writeSkill(claudeRoot, "humanizer/SKILL.md", body);

    expect(
      crawlSkills([
        { source: "hermes", path: skillsRoot },
        { source: "claude", path: claudeRoot },
      ]),
    ).toEqual([
      { name: "humanizer", description: "Same file.", source: "claude" },
      { name: "humanizer", description: "Same file.", source: "hermes" },
    ]);
  });

  it("reports nothing for a root that does not exist", () => {
    expect(
      crawlSkills([{ source: "hermes", path: join(directory, "gone") }]),
    ).toEqual([]);
  });

  it("does not follow a symlink planted in the tree", () => {
    const outside = join(directory, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(
      join(outside, "SKILL.md"),
      ["---", "name: leaked", "description: Outside the root.", "---"].join(
        "\n",
      ),
    );
    linkDirectory(outside, join(skillsRoot, "planted"));

    expect(crawlSkills([{ source: "hermes", path: skillsRoot }])).toEqual([]);
  });

  it("skips a file too large to be a skill document", () => {
    // The crawl reads a file whole, so the size is bounded before the read rather
    // than after it.
    const big = ["---", "name: huge", "---", "x".repeat(1024 * 1024 + 1)].join(
      "\n",
    );
    writeSkill(skillsRoot, "huge/SKILL.md", big);

    expect(crawlSkills([{ source: "hermes", path: skillsRoot }])).toEqual([]);
  });

  it("keeps one entry when two paths carry the same name in one source", () => {
    const body = ["---", "name: humanizer", "description: First.", "---"].join(
      "\n",
    );
    writeSkill(skillsRoot, "humanizer/SKILL.md", body);
    writeSkill(skillsRoot, "writing/SKILL.md", body);

    const skills = crawlSkills([{ source: "hermes", path: skillsRoot }]);

    expect(skills).toHaveLength(1);
    expect(skills[0]?.name).toBe("humanizer");
  });
});

describe("defaultSkillRoots", () => {
  it("reads the adapters' trees, the shared conventions, and a project tree", () => {
    const home = "/home/someone";
    const project = "/repos/project";
    const roots = defaultSkillRoots(home, project);

    // Paths are joined, not spelled: the same tree is a different string on
    // Windows, and the root names the platform's separator by construction.
    expect(roots).toEqual([
      { source: "hermes", path: join(home, ".hermes", "skills") },
      { source: "claude", path: join(home, ".claude", "skills") },
      // The vendor-neutral location and the two other CLI conventions: a
      // person's skills are not only where one adapter happens to keep them.
      { source: "agents", path: join(home, ".agents", "skills") },
      { source: "codex", path: join(home, ".codex", "skills") },
      { source: "gemini", path: join(home, ".gemini", "skills") },
      { source: "project", path: join(project, ".skills") },
    ]);
  });

  it("crawls a project-local tree beside the user's own", () => {
    const project = join(directory, "project");
    mkdirSync(join(project, ".skills"), { recursive: true });
    writeSkill(
      join(project, ".skills"),
      "release-checklist/SKILL.md",
      ["---", "name: release-checklist", "description: Local.", "---"].join(
        "\n",
      ),
    );
    writeSkill(
      skillsRoot,
      "humanizer/SKILL.md",
      ["---", "name: humanizer", "---"].join("\n"),
    );

    const skills = crawlSkills([
      { source: "project", path: join(project, ".skills") },
      { source: "hermes", path: skillsRoot },
    ]);

    expect(skills.map((skill) => `${skill.source}:${skill.name}`)).toEqual([
      "hermes:humanizer",
      "project:release-checklist",
    ]);
  });

  it("omits the project root when no project is named", () => {
    expect(
      defaultSkillRoots("/home/someone").map((root) => root.source),
    ).toEqual(["hermes", "claude", "agents", "codex", "gemini"]);
  });
});

describe("createSkillCatalog", () => {
  it("reuses the crawl until its ttl elapses", () => {
    const roots: SkillRoot[] = [{ source: "hermes", path: skillsRoot }];
    writeSkill(
      skillsRoot,
      "humanizer/SKILL.md",
      ["---", "name: humanizer", "---"].join("\n"),
    );
    const catalog = createSkillCatalog(roots, 60_000);

    expect(catalog().map((skill) => skill.name)).toEqual(["humanizer"]);

    writeSkill(
      skillsRoot,
      "review/SKILL.md",
      ["---", "name: review", "---"].join("\n"),
    );

    expect(catalog().map((skill) => skill.name)).toEqual(["humanizer"]);
  });
});
