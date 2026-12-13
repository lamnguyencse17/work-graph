import {
  boardIdSchema,
  eventIdSchema,
  interactionIdSchema,
  nodeIdSchema,
  runIdSchema,
  stageNodeIdSchema,
} from "@work-graph/contracts";

/**
 * The branded ids a test fixture needs, parsed from its literals.
 *
 * A fixture is a literal by design — `"b_1"` is easier to read than a parse call —
 * so the brand enters here, once, and the test body stays literal. Production code
 * has no equivalent helper: there the id comes from a row mapper that already
 * parses, which is the whole point of branding it.
 */
export const boardId = (value: string) => boardIdSchema.parse(value);
export const nodeId = (value: string) => nodeIdSchema.parse(value);
export const stageId = (value: string) => stageNodeIdSchema.parse(value);
export const runId = (value: number) => runIdSchema.parse(value);
export const eventId = (value: number) => eventIdSchema.parse(value);
export const interactionId = (value: string) =>
  interactionIdSchema.parse(value);
