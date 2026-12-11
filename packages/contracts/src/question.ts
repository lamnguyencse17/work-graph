import { z } from "zod";
import { idSchema, timestampSchema, tokenUsageSchema } from "./scalars";
import { validateNoSecrets } from "./security";

/**
 * A question asked beside the card, answered once, and never folded into it.
 *
 * A card's requests are instructions: the next run carries them and acts on them.
 * A question is not an instruction, and answering one must not change what the
 * card is or what the next run is told — so a question lives in its own table,
 * with no brief path to the card at all. The compiler never reads this.
 *
 * `asked_context` is the snapshot the answer was written against, so an answer
 * read a day later still says what the model was looking at.
 */
export const questionStatusSchema = z.enum([
  "queued",
  "running",
  "answered",
  "failed",
  "cancelled",
]);
export type QuestionStatus = z.infer<typeof questionStatusSchema>;

const bodySchema = z
  .string()
  .min(1)
  .max(4_000)
  .refine((value) => value.trim().length > 0, {
    message: "a question must say something",
  });

/** A screenshot is the usual way a person shows a card's defect; four is plenty. */
export const QUESTION_ATTACHMENT_LIMIT = 4;
/** 6 MB decoded: a retina screenshot, not a video. */
export const QUESTION_ATTACHMENT_BYTES = 6 * 1024 * 1024;

export const questionAttachmentMediaTypeSchema = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
export type QuestionAttachmentMediaType = z.infer<
  typeof questionAttachmentMediaTypeSchema
>;

/** What the person attached, as the panel holds it before the ask is sent. */
export const questionAttachmentInputSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => !value.includes("/") && !value.includes("\\"), {
        message: "an attachment name is a file name, not a path",
      }),
    media_type: questionAttachmentMediaTypeSchema,
    data_base64: z.string().min(1),
  })
  .strict();
export type QuestionAttachmentInput = z.infer<
  typeof questionAttachmentInputSchema
>;

/** What the row keeps: the file is on disk, this says what it was. */
export const questionAttachmentSchema = z
  .object({
    name: z.string().min(1),
    media_type: questionAttachmentMediaTypeSchema,
    size_bytes: z.number().int().positive(),
  })
  .strict();
export type QuestionAttachment = z.infer<typeof questionAttachmentSchema>;

export const questionCreateSchema = z
  .object({
    body: bodySchema,
    attachments: z
      .array(questionAttachmentInputSchema)
      .max(QUESTION_ATTACHMENT_LIMIT)
      .default([]),
  })
  .strict()
  .superRefine((question, ctx) => {
    validateNoSecrets(question.body, ctx, ["body"]);
    question.attachments.forEach((attachment, index) => {
      // Base64 is four characters per three bytes; the cap is checked before
      // anything is decoded, so an oversized body is refused without allocating it.
      const decoded = Math.floor((attachment.data_base64.length * 3) / 4);
      if (decoded > QUESTION_ATTACHMENT_BYTES) {
        ctx.addIssue({
          code: "custom",
          path: ["attachments", index, "data_base64"],
          message: "an attachment is at most 6 MB",
        });
      }
    });
  });
export type QuestionCreate = z.infer<typeof questionCreateSchema>;

export const nodeQuestionSchema = z
  .object({
    id: idSchema,
    node_id: idSchema,
    body: bodySchema,
    status: questionStatusSchema,
    /** The answer, when there is one. A failed question carries the error instead. */
    answer: z.string().nullable(),
    error: z
      .object({
        code: z.string().min(1),
        message: z.string().min(1),
      })
      .strict()
      .nullable(),
    /** Which model answered, so a stale answer is attributable. */
    platform: z.enum(["hermes", "claude"]).nullable(),
    model: z.string().min(1).nullable(),
    usage: tokenUsageSchema.nullable(),
    /**
     * The run this question was handed to when the snapshot could not answer it.
     * The run reads the question as a request, so its answer lands in the thread
     * and its files on the card; this is the pointer back, so the panel can say
     * where the answer went instead of pretending the question was answered here.
     */
    escalated_run_id: z.number().int().positive().nullable().optional(),
    /** The files the person attached, as they were stored for this question. */
    attachments: z.array(questionAttachmentSchema).default([]),
    created_at: timestampSchema,
    answered_at: timestampSchema.nullable(),
  })
  .strict();
export type NodeQuestion = z.infer<typeof nodeQuestionSchema>;
