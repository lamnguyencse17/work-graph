import { z } from "zod";
import { jsonRecordSchema } from "./json";
import { idSchema, intIdSchema, timestampSchema } from "./scalars";
import { validateNoSecrets } from "./security";

export const runCommandKindSchema = z.enum(["interrupt", "steer", "answer"]);
export type RunCommandKind = z.infer<typeof runCommandKindSchema>;

export const runCommandStateSchema = z.enum([
  "accepted",
  "claimed",
  "applied",
  "rejected",
  "expired",
  "abandoned",
]);
export type RunCommandState = z.infer<typeof runCommandStateSchema>;

/**
 * Idempotency keys are client-supplied identifiers, not prose. Restricting the
 * alphabet keeps retries comparable as exact strings and out of free-text
 * channels that could carry secrets.
 */
export const runCommandIdempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    "must contain only letters, digits, dots, colons, underscores, or hyphens",
  );

/** A durable failure code, not prose. Kept separate from transport error codes. */
export const runCommandFailureCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/, "must be an UPPER_SNAKE code");
export type RunCommandFailureCode = z.infer<typeof runCommandFailureCodeSchema>;
/**
 * The executor's claim aged past its lease, so delivery is unknown. Distinct
 * from rejection, where the executor refused, and from abandonment, where the
 * run ended first and the command provably never ran.
 */
export const RUN_COMMAND_LEASE_EXPIRED_CODE =
  "COMMAND_LEASE_EXPIRED" as const satisfies RunCommandFailureCode;

/** The run reached a terminal state before the command was claimed. */
export const RUN_COMMAND_RUN_TERMINAL_CODE =
  "RUN_TERMINAL" as const satisfies RunCommandFailureCode;

/** The answer's run can no longer continue: it already has one, or its chain is at the bound. */
export const RUN_COMMAND_CONTINUATION_LIMIT_CODE =
  "COMMAND_CONTINUATION_LIMIT" as const satisfies RunCommandFailureCode;

/** The answer names an interaction that is no longer waiting on this run. */
export const RUN_COMMAND_INTERACTION_MISMATCH_CODE =
  "COMMAND_INTERACTION_MISMATCH" as const satisfies RunCommandFailureCode;

/** The answer cannot be read as a resolution of its interaction. */
export const RUN_COMMAND_ANSWER_INVALID_CODE =
  "COMMAND_ANSWER_INVALID" as const satisfies RunCommandFailureCode;

/**
 * The executor cannot deliver this kind. Distinct from the transport-level
 * `COMMAND_UNSUPPORTED` refusal: this one is recorded on a claimed row whose
 * provider turned out not to implement the capability it advertised.
 */
export const RUN_COMMAND_UNSUPPORTED_CODE =
  "COMMAND_KIND_UNSUPPORTED" as const satisfies RunCommandFailureCode;

/**
 * The provider declined the answer instead of taking it: the dialog it names is
 * gone, or the verdict never crossed the wire. Distinct from `COMMAND_LEASE_EXPIRED`,
 * where delivery is genuinely unknown — here the executor knows nothing was
 * applied, so the human's dialog stays open and their answer can be sent again.
 */
export const RUN_COMMAND_PROVIDER_REFUSED_CODE =
  "COMMAND_PROVIDER_REFUSED" as const satisfies RunCommandFailureCode;

/**
 * The executor identity that owns a claimed command. It is a token, not prose,
 * and it is returned by every read, so it carries the same secret gate as the
 * other durable text fields.
 */
export const runCommandClaimOwnerSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9._:-]+$/, "must be an executor token, not prose")
  .superRefine((value, ctx) => validateNoSecrets(value, ctx));

export const interruptCommandPayloadSchema = z.object({}).strict();
export const steerCommandPayloadSchema = z
  .object({ message: z.string().trim().min(1).max(20_000) })
  .strict();
export const answerCommandPayloadSchema = z
  .object({
    interaction_id: idSchema,
    response: jsonRecordSchema,
  })
  .strict();

export type InterruptCommandPayload = z.infer<
  typeof interruptCommandPayloadSchema
>;
export type SteerCommandPayload = z.infer<typeof steerCommandPayloadSchema>;
export type AnswerCommandPayload = z.infer<typeof answerCommandPayloadSchema>;

const submissionBase = {
  idempotency_key: runCommandIdempotencyKeySchema,
};

const commandPayloadSchemas = {
  interrupt: interruptCommandPayloadSchema,
  steer: steerCommandPayloadSchema,
  answer: answerCommandPayloadSchema,
} as const;

function submissionMember(kind: RunCommandKind) {
  switch (kind) {
    case "interrupt":
      return z
        .object({
          kind: z.literal("interrupt"),
          ...submissionBase,
          payload: commandPayloadSchemas.interrupt,
        })
        .strict();
    case "steer":
      return z
        .object({
          kind: z.literal("steer"),
          ...submissionBase,
          payload: commandPayloadSchemas.steer,
        })
        .strict();
    case "answer":
      return z
        .object({
          kind: z.literal("answer"),
          ...submissionBase,
          payload: commandPayloadSchemas.answer,
        })
        .strict();
  }
}

/**
 * A submission is a discriminated union: each kind owns its payload shape, so
 * a steer without text and an answer without an interaction never reach the
 * durable command table.
 */
export const runCommandSubmissionSchema = z
  .discriminatedUnion("kind", [
    submissionMember("interrupt"),
    submissionMember("steer"),
    submissionMember("answer"),
  ])
  .superRefine((submission, ctx) => {
    validateNoSecrets(submission.idempotency_key, ctx, ["idempotency_key"]);
    validateNoSecrets(submission.payload, ctx, ["payload"]);
  });
export type RunCommandSubmission = z.infer<typeof runCommandSubmissionSchema>;

/** Classifies an untrusted kind before the full payload union is parsed. */
export const runCommandKindEnvelopeSchema = z
  .object({ kind: runCommandKindSchema })
  .passthrough();

type CommandStateFields = {
  readonly state: RunCommandState;
  readonly error_code: string | null;
  readonly claimed_at: string | null;
  readonly claimed_by: string | null;
  readonly applied_at: string | null;
  readonly rejected_at: string | null;
  readonly expired_at: string | null;
  readonly abandoned_at: string | null;
};

type CommandStateRule = {
  readonly required: readonly (keyof CommandStateFields)[];
  readonly forbidden: readonly (keyof CommandStateFields)[];
  /** The one failure code this state permits, when it permits any. */
  readonly errorCode?: RunCommandFailureCode;
};

/**
 * One state truth table for every command row. The SQL CHECK remains an
 * independent trust boundary that mirrors it.
 */
const RUN_COMMAND_STATE_RULES: Record<RunCommandState, CommandStateRule> = {
  accepted: {
    required: [],
    forbidden: [
      "error_code",
      "claimed_at",
      "claimed_by",
      "applied_at",
      "rejected_at",
      "expired_at",
      "abandoned_at",
    ],
  },
  claimed: {
    required: ["claimed_at", "claimed_by"],
    forbidden: [
      "error_code",
      "applied_at",
      "rejected_at",
      "expired_at",
      "abandoned_at",
    ],
  },
  applied: {
    required: ["claimed_at", "claimed_by", "applied_at"],
    forbidden: ["error_code", "rejected_at", "expired_at", "abandoned_at"],
  },
  rejected: {
    required: ["claimed_at", "claimed_by", "rejected_at", "error_code"],
    forbidden: ["applied_at", "expired_at", "abandoned_at"],
  },
  expired: {
    required: ["claimed_at", "claimed_by", "expired_at", "error_code"],
    forbidden: ["applied_at", "rejected_at", "abandoned_at"],
    errorCode: RUN_COMMAND_LEASE_EXPIRED_CODE,
  },
  abandoned: {
    required: ["abandoned_at", "error_code"],
    forbidden: [
      "claimed_at",
      "claimed_by",
      "applied_at",
      "rejected_at",
      "expired_at",
    ],
    errorCode: RUN_COMMAND_RUN_TERMINAL_CODE,
  },
};

function refineCommandState(
  command: CommandStateFields,
  ctx: z.RefinementCtx,
): void {
  const rule = RUN_COMMAND_STATE_RULES[command.state];
  for (const field of rule.required) {
    if (command[field] === null) {
      ctx.addIssue({
        code: "custom",
        message: `is required for ${command.state} commands`,
        path: [field],
      });
    }
  }
  for (const field of rule.forbidden) {
    if (command[field] !== null) {
      ctx.addIssue({
        code: "custom",
        message: `must be empty for ${command.state} commands`,
        path: [field],
      });
    }
  }
  if (rule.errorCode !== undefined && command.error_code !== rule.errorCode) {
    ctx.addIssue({
      code: "custom",
      message: `must be ${rule.errorCode} for ${command.state} commands`,
      path: ["error_code"],
    });
  }
}

const commandBase = {
  id: intIdSchema,
  run_id: intIdSchema,
  ...submissionBase,
  state: runCommandStateSchema,
  error_code: runCommandFailureCodeSchema.nullable(),
  claimed_at: timestampSchema.nullable(),
  claimed_by: runCommandClaimOwnerSchema.nullable(),
  applied_at: timestampSchema.nullable(),
  rejected_at: timestampSchema.nullable(),
  expired_at: timestampSchema.nullable(),
  abandoned_at: timestampSchema.nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
};

function commandMember(kind: RunCommandKind) {
  switch (kind) {
    case "interrupt":
      return z
        .object({
          ...commandBase,
          kind: z.literal("interrupt"),
          payload: commandPayloadSchemas.interrupt,
        })
        .strict();
    case "steer":
      return z
        .object({
          ...commandBase,
          kind: z.literal("steer"),
          payload: commandPayloadSchemas.steer,
        })
        .strict();
    case "answer":
      return z
        .object({
          ...commandBase,
          kind: z.literal("answer"),
          payload: commandPayloadSchemas.answer,
        })
        .strict();
  }
}

/** A durable command row, including its current application state. */
export const runCommandSchema = z
  .discriminatedUnion("kind", [
    commandMember("interrupt"),
    commandMember("steer"),
    commandMember("answer"),
  ])
  .superRefine((command, ctx) => {
    refineCommandState(command, ctx);
    validateNoSecrets(command.idempotency_key, ctx, ["idempotency_key"]);
    validateNoSecrets(command.error_code, ctx, ["error_code"]);
    validateNoSecrets(command.payload, ctx, ["payload"]);
  });
export type RunCommand = z.infer<typeof runCommandSchema>;
