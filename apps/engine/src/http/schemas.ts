import type { ZodType } from "zod";

import { validationError } from "./errors";

/**
 * The request schemas the routes validate with, re-exported from
 * `@work-graph/contracts` so one definition serves the engine and the client.
 * What stays here is the part only the engine can do: turning a Zod failure
 * into this server's error shape.
 */
export {
  boardStageSchema,
  boardCreateSchema,
  boardPatchSchema,
  boardTemplateSchema,
  providerProfileCreateSchema,
  providerProfilePatchSchema,
  workNodeCreateSchema,
  stageNodeCreateSchema,
  nodeCreateSchema,
  stagePatchSchema,
  nodePatchSchema,
  edgeCreateSchema,
  childCreateSchema,
  runStartSchema,
  runRetrySchema,
  runIdParamsSchema,
  transitionRequestSchema,
  idParamsSchema,
  nodeQuestionParamsSchema,
} from "@work-graph/contracts";

export function parseInput<Output>(
  schema: ZodType<Output>,
  value: unknown,
): Output {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw validationError(
      "Request validation failed.",
      result.error.issues.map((issue) => ({
        path: issue.path.map((segment) =>
          typeof segment === "number" ? segment : String(segment),
        ),
        message: issue.message,
      })),
    );
  }

  return result.data;
}
