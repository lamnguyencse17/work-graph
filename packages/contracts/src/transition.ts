import { z } from "zod";
import { idSchema, intIdSchema } from "./scalars";
import { validateNoSecrets } from "./security";

/**
 * Optional evidence prose. When present it must say something; an empty
 * string would let a proposal claim a detail it never supplied.
 */
const evidenceDetailSchema = z.string().min(1).optional();

/**
 * A test result is only evidence when it names the test and reports one of
 * the three terminal outcomes. A type-only entry proves nothing.
 */
export const testEvidenceSchema = z
  .object({
    type: z.literal("test"),
    name: z.string().min(1),
    status: z.enum(["passed", "failed", "skipped"]),
    detail: evidenceDetailSchema,
  })
  .strict();
export type TestEvidence = z.infer<typeof testEvidenceSchema>;

/**
 * Artifact evidence points at a durable artifact by id.
 */
export const artifactEvidenceSchema = z
  .object({
    type: z.literal("artifact"),
    id: idSchema,
    detail: evidenceDetailSchema,
  })
  .strict();
export type ArtifactEvidence = z.infer<typeof artifactEvidenceSchema>;

/**
 * A check result names the check and its status.
 */
export const checkEvidenceSchema = z
  .object({
    type: z.literal("check"),
    name: z.string().min(1),
    status: z.enum(["passed", "failed", "skipped"]),
    detail: evidenceDetailSchema,
  })
  .strict();
export type CheckEvidence = z.infer<typeof checkEvidenceSchema>;

/**
 * Evidence attached to a transition proposal. Each variant carries the fields
 * that make it verifiable, so a bare type tag is rejected.
 */
export const transitionEvidenceSchema = z.discriminatedUnion("type", [
  testEvidenceSchema,
  artifactEvidenceSchema,
  checkEvidenceSchema,
]);
export type TransitionEvidence = z.infer<typeof transitionEvidenceSchema>;

export const approvalRequestSchema = z
  .object({
    approver: z.enum(["human", "reviewer"]),
    reason: z.string().min(1),
  })
  .strict();
export type ApprovalRequest = z.infer<typeof approvalRequestSchema>;

export const transitionProposalSchema = z
  .object({
    node_id: idSchema,
    run_id: intIdSchema,
    proposed_state: z.string().min(1),
    summary: z.string().min(1),
    evidence: z.array(transitionEvidenceSchema).default([]),
    completed_checks: z.array(z.string().min(1)).default([]),
    unresolved_risks: z.array(z.string().min(1)).default([]),
    approval_request: approvalRequestSchema.nullable().default(null),
  })
  .strict()
  .superRefine((proposal, ctx) => {
    // Proposal prose is untrusted free text, so a credential pasted into any
    // field is caught by value rather than by field name. Evidence is scanned
    // as a whole so every present field, including name and detail, is read.
    validateNoSecrets(proposal.summary, ctx, ["summary"]);
    validateNoSecrets(proposal.completed_checks, ctx, ["completed_checks"]);
    validateNoSecrets(proposal.unresolved_risks, ctx, ["unresolved_risks"]);

    if (proposal.approval_request !== null) {
      validateNoSecrets(proposal.approval_request.reason, ctx, [
        "approval_request",
        "reason",
      ]);
    }

    proposal.evidence.forEach((entry, index) => {
      validateNoSecrets(entry, ctx, ["evidence", index]);
    });
  });
export type TransitionProposal = z.infer<typeof transitionProposalSchema>;
