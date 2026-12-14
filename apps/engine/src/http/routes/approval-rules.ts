import type { FastifyInstance } from "fastify";
import { z } from "zod";

import {
  ApprovalRuleError,
  type ApprovalRule,
  type ApprovalRulesRepository,
} from "../../runtime/approval-rules";
import type { GraphRepository } from "../../graph/repository";
import { HttpError, notFound } from "../errors";
import { idParamsSchema, parseInput } from "../schemas";

export interface ApprovalRuleRouteDeps {
  readonly graph: GraphRepository;
  readonly rules: ApprovalRulesRepository;
}

/**
 * The pattern an operator types. Length and shape are the store's business —
 * `patternRefusal` explains a refusal in words the person who typed it can act
 * on — so the wire only insists it is a string.
 */
const patternSchema = z.object({ pattern: z.string() }).strict();

/** The single-user local engine has one human; a rule records who gave it. */
const LOCAL_OPERATOR = "human_local";

export function registerApprovalRuleRoutes(
  app: FastifyInstance,
  deps: ApprovalRuleRouteDeps,
): void {
  app.get("/api/boards/:id/approval-rules", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    if (deps.graph.getBoard(id) === null) {
      throw notFound("board", id);
    }
    return {
      // Live rules take part in a match; the revoked ones are the history of
      // permissions this board has held, which is why both are returned.
      live: deps.rules.livePatterns(id),
      rules: deps.rules.list(id),
    };
  });

  app.post("/api/boards/:id/approval-rules", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const { pattern } = parseInput(patternSchema, request.body);
    if (deps.graph.getBoard(id) === null) {
      throw notFound("board", id);
    }
    return reply.code(201).send({
      rule: translate(
        () =>
          deps.rules.grant({ boardId: id, pattern, grantedBy: LOCAL_OPERATOR }),
        { pattern, boardId: id },
      ),
    });
  });

  app.post("/api/boards/:id/approval-rules/revoke", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const { pattern } = parseInput(patternSchema, request.body);
    if (deps.graph.getBoard(id) === null) {
      throw notFound("board", id);
    }
    return {
      rule: translate(
        () =>
          deps.rules.revoke({
            boardId: id,
            pattern,
            revokedBy: LOCAL_OPERATOR,
          }),
        { pattern, boardId: id },
      ),
    };
  });
}

/**
 * A refusal the operator can act on. The store's own words are carried through
 * rather than replaced: "A rule matches a single command" tells the person what
 * to type next, where "invalid pattern" tells them nothing.
 */
function translate(
  run: () => ApprovalRule,
  context: { readonly pattern: string; readonly boardId: string },
): ApprovalRule {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof ApprovalRuleError)) throw error;
    switch (error.reason) {
      case "pattern_refused":
        throw new HttpError(422, "APPROVAL_PATTERN_REFUSED", error.message, {
          pattern: context.pattern,
        });
      case "already_live":
        throw new HttpError(409, "APPROVAL_RULE_EXISTS", error.message, {
          pattern: context.pattern,
        });
      case "not_live":
        throw new HttpError(404, "APPROVAL_RULE_NOT_FOUND", error.message, {
          pattern: context.pattern,
        });
      case "unknown_board":
        throw new HttpError(404, "BOARD_NOT_FOUND", error.message, {
          board_id: context.boardId,
        });
    }
  }
}
