import { columnSchema, type Column } from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import {
  laneAllowedSkills,
  laneSkillsGranted,
  laneToolAccess,
  narrowSkillToolSpecs,
} from "../../src/providers/shared/lane-access";

function column(policy: Record<string, unknown>): Column {
  return columnSchema.parse({
    id: "c_research",
    board_id: "b_01",
    name: "Research",
    description: "",
    guide_markdown: "Find the facts.",
    order: 1,
    color_token: null,
    icon: null,
    workflow_state: "research",
    policy,
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: {
      max_attempts: 1,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    },
    policy_version: 1,
  });
}

describe("laneToolAccess", () => {
  it("inherits both capabilities when the run sits in no lane", () => {
    expect(laneToolAccess(null)).toEqual({ browser: null, skills: null });
  });

  it("reads browser and skill access from the lane", () => {
    expect(
      laneToolAccess(column({ allow_browser: true, allow_skills: false })),
    ).toEqual({ browser: true, skills: false });
  });

  it("treats a skill selection as the grant when the switch stays at inherit", () => {
    // A person who names skills has asked for skill access; leaving the switch at
    // "inherit" must not make the selection inert.
    const lane = column({ allow_skills: null, allowed_skills: ["humanizer"] });

    expect(laneToolAccess(lane).skills).toBe(true);
    expect(laneSkillsGranted(lane)).toBe(true);
  });

  it("does not grant skills when the lane names none and inherits", () => {
    const lane = column({});

    expect(laneToolAccess(lane).skills).toBeNull();
    expect(laneAllowedSkills(lane)).toEqual([]);
  });
});

describe("narrowSkillToolSpecs", () => {
  it("narrows the skill tool to the names a lane chose", () => {
    expect(
      narrowSkillToolSpecs(
        ["Read", "Skill", "WebFetch"],
        ["humanizer", "review"],
      ),
    ).toEqual(["Read", "Skill(humanizer)", "Skill(review)", "WebFetch"]);
  });

  it("leaves the bare skill tool when the lane names none", () => {
    expect(narrowSkillToolSpecs(["Read", "Skill"], [])).toEqual([
      "Read",
      "Skill",
    ]);
  });
});
