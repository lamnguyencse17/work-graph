import type { RefinementCtx } from "zod";

/**
 * Shared reviewer-separation rule. Callers keep their own trigger and message;
 * this helper owns only the equality check.
 */
export function addReviewerSeparationIssue(
  ctx: RefinementCtx,
  executorId: string | null,
  reviewerId: string | null,
  path: (string | number)[],
  message: string,
): void {
  if (executorId === null || reviewerId === null || executorId !== reviewerId) {
    return;
  }

  ctx.addIssue({
    code: "custom",
    message,
    path,
  });
}
