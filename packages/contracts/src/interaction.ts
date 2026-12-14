import { z, type RefinementCtx } from "zod";
import { jsonRecordSchema } from "./json";
import {
  interactionIdSchema,
  idSchema,
  intIdSchema,
  nodeIdSchema,
  timestampSchema,
} from "./scalars";
import { validateNoSecrets } from "./security";

export const interactionTypeSchema = z.enum(["question", "approval", "steer"]);
export type InteractionType = z.infer<typeof interactionTypeSchema>;

/**
 * The dialog kinds a provider can block on. `steer` is a human-initiated
 * command, never something an adapter asks for, so the provider contract uses
 * this narrowed enum and cannot drift from the interaction types.
 */
export const providerDialogTypeSchema = interactionTypeSchema.exclude([
  "steer",
]);
export type ProviderDialogType = z.infer<typeof providerDialogTypeSchema>;

export const interactionStatusSchema = z.enum([
  "waiting",
  "answered",
  "approved",
  "rejected",
  "expired",
  "cancelled",
  "stale",
]);
export type InteractionStatus = z.infer<typeof interactionStatusSchema>;

/**
 * Who resolved an approval. A reviewer run names a different run and a
 * different node from the interaction's, and a reviewer node names a
 * different node, so self-approval is unrepresentable.
 */
export const approverKindSchema = z.enum([
  "human",
  "reviewer_run",
  "reviewer_node",
]);
export type ApproverKind = z.infer<typeof approverKindSchema>;

/**
 * Request payload shown to the human. Options only constrain the answer; they
 * never bypass the interaction binding. Title, prompt, options, and context
 * are free-form text or bounded JSON, so every one of them is scanned for
 * credential values rather than trusting a key heuristic.
 */
export const interactionRequestSchema = z
  .object({
    title: z.string().min(1),
    prompt: z.string().min(1),
    options: z.array(z.string().min(1)).default([]),
    context: jsonRecordSchema.default({}),
  })
  .strict()
  .superRefine((request, ctx) => {
    validateNoSecrets(request.title, ctx, ["title"]);
    validateNoSecrets(request.prompt, ctx, ["prompt"]);
    validateNoSecrets(request.options, ctx, ["options"]);
    validateNoSecrets(request.context, ctx, ["context"]);
  });
export type InteractionRequest = z.infer<typeof interactionRequestSchema>;

/**
 * Text that must carry content rather than whitespace. The caller supplies
 * the field-specific message so failures stay actionable.
 */
function nonBlankTextSchema(message: string) {
  return z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0, { error: message });
}

/** Fields every interaction carries, whatever its status. */
const interactionBaseShape = {
  id: interactionIdSchema,
  node_id: nodeIdSchema,
  run_id: intIdSchema,
  request: interactionRequestSchema,
  created_at: timestampSchema,
};

/** Every response names its author and may carry a free-form note. */
const responseMetaShape = {
  note: z.string().nullable().default(null),
  responded_by: idSchema,
};

/**
 * How far an approval reaches. `once` is what an approval always meant: this
 * ask, and the next one asks again. `this_run` extends it to the rest of the run
 * that asked, and `board_prefix` remembers the command for the board, which is a
 * standing permission and therefore a separate, audited record rather than a
 * property of one answer.
 */
export const approvalScopeSchema = z.enum(["once", "this_run", "board_prefix"]);
export type ApprovalScope = z.infer<typeof approvalScopeSchema>;

/**
 * Answers and notes are free-form text, so a credential pasted into either
 * one is caught by value instead of by field name.
 */
function validateResponseText(
  response: { answer: string | null; note: string | null },
  ctx: RefinementCtx,
): void {
  validateNoSecrets(response.answer, ctx, ["answer"]);
  validateNoSecrets(response.note, ctx, ["note"]);
}

/** An answer to a question or steer: an approval verdict is impossible. */
const answeredResponseSchema = z
  .object({
    ...responseMetaShape,
    answer: nonBlankTextSchema(
      "answer must be non-empty when the interaction is answered",
    ),
    approved: z.null().default(null),
  })
  .strict()
  .superRefine(validateResponseText);

/**
 * An approval response. The verdict is supplied per status so that only the
 * value that status permits is representable; a stale approval retains
 * whichever verdict it recorded before it was invalidated.
 */
function approvalResponseSchema<Verdict extends z.ZodType<boolean>>(
  verdict: Verdict,
) {
  return z
    .object({
      ...responseMetaShape,
      answer: z.string().nullable().default(null),
      approved: verdict,
    })
    .strict()
    .superRefine(validateResponseText);
}

/** A recorded response to an interaction that has been resolved. */
export const interactionResponseSchema = z.union([
  answeredResponseSchema,
  approvalResponseSchema(z.boolean()),
]);
export type InteractionResponse = z.infer<typeof interactionResponseSchema>;

/** While no decision exists, the response slot stays empty. */
const unansweredShape = {
  response: z.null().default(null),
  answered_at: z.null().default(null),
};

/** Only decided approvals name an approver. */
const absentApproverShape = {
  approver_kind: z.null().default(null),
  approver_run_id: z.null().default(null),
  approver_node_id: z.null().default(null),
};

/** Only a stale approval records staleness. */
const absentStaleShape = {
  stale_at: z.null().default(null),
  stale_reason: z.null().default(null),
};

/** A stale approval keeps the decision it recorded and says why it lapsed. */
const staleRecordShape = {
  stale_at: timestampSchema,
  stale_reason: nonBlankTextSchema(
    "stale_reason must be non-empty once the interaction is stale",
  ),
};

/**
 * A stale reason is free-form text, so a credential pasted into it is caught
 * by value the same way request text is.
 */
function validateStaleReason(
  interaction: { stale_reason: string },
  ctx: RefinementCtx,
): void {
  validateNoSecrets(interaction.stale_reason, ctx, ["stale_reason"]);
}

/** A decided approval names who resolved it; kind decides the binding. */
const approverBindingShape = {
  approver_kind: approverKindSchema,
  approver_run_id: intIdSchema.nullable().default(null),
  approver_node_id: nodeIdSchema.nullable().default(null),
};

/**
 * An interaction that has not been resolved. Type stays unconstrained
 * because a question, steer, or approval can all be waiting, expired, or
 * cancelled, and none of them may carry a response, approver, or staleness.
 */
function unresolvedInteractionSchema<
  Status extends "waiting" | "expired" | "cancelled",
>(status: Status) {
  return z
    .object({
      ...interactionBaseShape,
      type: interactionTypeSchema,
      status: z.literal(status),
      ...unansweredShape,
      ...absentApproverShape,
      ...absentStaleShape,
    })
    .strict();
}

/** An answered interaction is a question or steer, never an approval. */
const answeredInteractionSchema = z
  .object({
    ...interactionBaseShape,
    type: z.enum(["question", "steer"]),
    status: z.literal("answered"),
    response: answeredResponseSchema,
    answered_at: timestampSchema,
    ...absentApproverShape,
    ...absentStaleShape,
  })
  .strict();

const waitingInteractionSchema = unresolvedInteractionSchema("waiting");
const expiredInteractionSchema = unresolvedInteractionSchema("expired");
const cancelledInteractionSchema = unresolvedInteractionSchema("cancelled");

/** The approver fields a resolved approval must keep consistent. */
interface ApproverBinding {
  run_id: number;
  node_id: string;
  approver_kind: ApproverKind;
  approver_run_id: number | null;
  approver_node_id: string | null;
}

/**
 * Compile-time exhaustiveness guard. A new approver kind without a matching
 * case narrows this call to a type error instead of silently skipping the
 * binding checks for that kind.
 */
function assertNever(value: never): never {
  throw new Error(`Unhandled approver kind: ${String(value)}`);
}

/**
 * Each approver kind names exactly the targets it resolves, and those targets
 * must differ from the run and node that requested the interaction. A
 * reviewer run must name the separate node it ran on so a run cannot approve
 * on behalf of the node under review.
 */
function validateApproverBinding(
  interaction: ApproverBinding,
  ctx: RefinementCtx,
): void {
  const { run_id: runId, node_id: nodeId } = interaction;

  switch (interaction.approver_kind) {
    case "human":
      if (interaction.approver_run_id !== null) {
        ctx.addIssue({
          code: "custom",
          message: "approver_run_id must be null for a human approver",
          path: ["approver_run_id"],
        });
      }

      if (interaction.approver_node_id !== null) {
        ctx.addIssue({
          code: "custom",
          message: "approver_node_id must be null for a human approver",
          path: ["approver_node_id"],
        });
      }
      return;

    case "reviewer_run":
      if (interaction.approver_run_id === null) {
        ctx.addIssue({
          code: "custom",
          message: "approver_run_id is required for a reviewer_run approver",
          path: ["approver_run_id"],
        });
      } else if (interaction.approver_run_id === runId) {
        ctx.addIssue({
          code: "custom",
          message:
            "approver_run_id must differ from run_id; a run cannot approve itself",
          path: ["approver_run_id"],
        });
      }

      if (interaction.approver_node_id === null) {
        ctx.addIssue({
          code: "custom",
          message: "approver_node_id is required for a reviewer_run approver",
          path: ["approver_node_id"],
        });
      } else if (interaction.approver_node_id === nodeId) {
        ctx.addIssue({
          code: "custom",
          message:
            "approver_node_id must differ from node_id; a reviewer_run approver must name another node",
          path: ["approver_node_id"],
        });
      }
      return;

    case "reviewer_node":
      if (interaction.approver_node_id === null) {
        ctx.addIssue({
          code: "custom",
          message: "approver_node_id is required for a reviewer_node approver",
          path: ["approver_node_id"],
        });
      } else if (interaction.approver_node_id === nodeId) {
        ctx.addIssue({
          code: "custom",
          message:
            "approver_node_id must differ from node_id; a node cannot approve its own interaction",
          path: ["approver_node_id"],
        });
      }

      if (interaction.approver_run_id !== null) {
        ctx.addIssue({
          code: "custom",
          message: "approver_run_id must be null for a reviewer_node approver",
          path: ["approver_run_id"],
        });
      }
      return;

    default:
      return assertNever(interaction.approver_kind);
  }
}

/**
 * A decided approval, refined so its approver binding holds by construction.
 * Every approved, rejected, and stale variant is built through this function,
 * so the union cannot admit an unbound approver.
 */
function resolvedApprovalInteractionSchema<
  Schema extends z.ZodType<ApproverBinding>,
>(schema: Schema): Schema {
  return schema.superRefine((interaction, ctx) => {
    validateApproverBinding(interaction, ctx);
  });
}

/**
 * Fields shared by every decided approval. Staleness is layered on per
 * variant so an approved or rejected interaction cannot record it.
 */
function decidedApprovalShape<
  Status extends "approved" | "rejected" | "stale",
  Response extends z.ZodType,
>(status: Status, response: Response) {
  return {
    ...interactionBaseShape,
    type: z.literal("approval"),
    status: z.literal(status),
    response,
    answered_at: timestampSchema,
    ...approverBindingShape,
  };
}

const approvedInteractionSchema = resolvedApprovalInteractionSchema(
  z
    .object({
      ...decidedApprovalShape(
        "approved",
        approvalResponseSchema(z.literal(true)),
      ),
      ...absentStaleShape,
    })
    .strict(),
);

const rejectedInteractionSchema = resolvedApprovalInteractionSchema(
  z
    .object({
      ...decidedApprovalShape(
        "rejected",
        approvalResponseSchema(z.literal(false)),
      ),
      ...absentStaleShape,
    })
    .strict(),
);

/** A stale approval retains the decision it recorded and why it lapsed. */
const staleApprovalInteractionSchema = resolvedApprovalInteractionSchema(
  z
    .object({
      ...decidedApprovalShape("stale", approvalResponseSchema(z.boolean())),
      ...staleRecordShape,
    })
    .strict()
    .superRefine(validateStaleReason),
);

/**
 * A human decision bound to exactly one node and run, selected by status so
 * impossible states cannot be expressed: an unresolved interaction carries no
 * response, an answered one carries a non-empty answer, an approval carries a
 * verdict matching its status plus a bound approver, and a stale approval
 * keeps the decision it recorded before its result was invalidated. Each
 * resolved approval variant validates its approver binding itself, so the
 * union cannot admit an unbound approver.
 */
export const interactionSchema = z.discriminatedUnion("status", [
  waitingInteractionSchema,
  expiredInteractionSchema,
  cancelledInteractionSchema,
  answeredInteractionSchema,
  approvedInteractionSchema,
  rejectedInteractionSchema,
  staleApprovalInteractionSchema,
]);
export type Interaction = z.infer<typeof interactionSchema>;
