import type { FastifyInstance } from "fastify";
import type { SkillEntry } from "../../skills/catalog";

/**
 * The skills installed on this machine, for the lane form to offer. Read-only and
 * local: no credential, no network, and nothing is written back.
 */
export function registerSkillRoutes(
  app: FastifyInstance,
  deps: { readonly skills: () => readonly SkillEntry[] },
): void {
  app.get("/api/skills", async () => ({ skills: deps.skills() }));
}
