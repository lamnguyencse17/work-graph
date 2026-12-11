import {
  RUN_STATUS_CLASS,
  type RetryAction,
  type Retryability,
  type RetryPolicy,
  type Run,
} from "@work-graph/contracts";

/** Durable facts needed to classify one run without consulting a provider. */
export interface ClassifyRetryInput {
  readonly run: Run;
  readonly policy: RetryPolicy;
  /** Whether the run's current platform may be used for another attempt. */
  readonly platformAllowed: boolean;
  /** Whether the run's current model may be used for another attempt. */
  readonly modelAllowed: boolean;
  readonly checkpointAvailable: boolean;
  /** Whether a required human decision has already been obtained. */
  readonly humanApprovalAvailable: boolean;
  /** Whether durable run facts are sufficient to classify retry. */
  readonly classificationKnown?: boolean;
}

/**
 * Retry fields ready to copy onto a run. `reason` maps to the run contract's
 * `retry_reason`; action values use the contract type directly.
 */
export interface RetryClassification {
  readonly retryability: Retryability;
  readonly reason: string | null;
  readonly retry_actions: RetryAction[];
}

const ACTION_ORDER: readonly RetryAction["action"][] = [
  "retry_same",
  "retry_with_changes",
  "resume_checkpoint",
  "request_approval",
  "change_workspace",
  "change_platform",
  "change_model",
  "stop",
];

function enabled(action: RetryAction["action"]): RetryAction {
  return { action, enabled: true, disabled_reason: null };
}

function disabled(
  action: RetryAction["action"],
  disabledReason: string,
): RetryAction {
  return { action, enabled: false, disabled_reason: disabledReason };
}

function stoppedActions(disabledReason: string): RetryAction[] {
  return ACTION_ORDER.map((action) =>
    action === "stop" ? enabled(action) : disabled(action, disabledReason),
  );
}

function notApplicable(): RetryClassification {
  return { retryability: "not_applicable", reason: null, retry_actions: [] };
}

function nonRetriable(
  reason: string,
  disabledReason: string,
): RetryClassification {
  return {
    retryability: "non_retriable",
    reason,
    retry_actions: stoppedActions(disabledReason),
  };
}

function approvalDisabledReason(policy: RetryPolicy): string {
  if (!policy.requires_human_approval) {
    return "human approval is not required";
  }

  return "human approval is already available";
}

function checkpointDisabledReason(
  policy: RetryPolicy,
  checkpointAvailable: boolean,
): string {
  if (!policy.prefer_checkpoint_resume) {
    return "checkpoint resume is not preferred";
  }

  return checkpointAvailable
    ? "configuration changes are required before retry"
    : "no checkpoint is available";
}

function sameRetryDisabledReason(
  platformMismatch: boolean,
  modelMismatch: boolean,
  humanApprovalMismatch: boolean,
): string {
  if (humanApprovalMismatch) {
    return "human approval is required";
  }

  if (platformMismatch && modelMismatch) {
    return "platform and model are not allowed for retry";
  }

  if (platformMismatch) {
    return "platform is not allowed for retry";
  }

  return "model is not allowed for retry";
}

function changedActions(input: ClassifyRetryInput): RetryAction[] {
  const { policy, platformAllowed, modelAllowed, humanApprovalAvailable } =
    input;
  const platformMismatch =
    !platformAllowed ||
    (policy.allowed_platforms.length > 0 &&
      !policy.allowed_platforms.includes(input.run.platform));
  const modelMismatch =
    !modelAllowed ||
    (policy.allowed_models.length > 0 &&
      !policy.allowed_models.includes(input.run.model));
  const humanApprovalMismatch =
    policy.requires_human_approval && !humanApprovalAvailable;

  return [
    disabled(
      "retry_same",
      sameRetryDisabledReason(
        platformMismatch,
        modelMismatch,
        humanApprovalMismatch,
      ),
    ),
    enabled("retry_with_changes"),
    disabled(
      "resume_checkpoint",
      checkpointDisabledReason(policy, input.checkpointAvailable),
    ),
    humanApprovalMismatch
      ? enabled("request_approval")
      : disabled("request_approval", approvalDisabledReason(policy)),
    disabled("change_workspace", "no workspace change is required"),
    platformMismatch
      ? enabled("change_platform")
      : disabled("change_platform", "platform is already allowed for retry"),
    modelMismatch
      ? enabled("change_model")
      : disabled("change_model", "model is already allowed for retry"),
    enabled("stop"),
  ];
}

function retriableActions(input: ClassifyRetryInput): RetryAction[] {
  const { policy, checkpointAvailable } = input;
  const useCheckpoint = policy.prefer_checkpoint_resume && checkpointAvailable;

  return [
    enabled("retry_same"),
    disabled(
      "retry_with_changes",
      "current configuration can be retried without changes",
    ),
    useCheckpoint
      ? enabled("resume_checkpoint")
      : disabled(
          "resume_checkpoint",
          checkpointDisabledReason(policy, checkpointAvailable),
        ),
    disabled("request_approval", approvalDisabledReason(policy)),
    disabled("change_workspace", "no workspace change is required"),
    disabled("change_platform", "platform is already allowed for retry"),
    disabled("change_model", "model is already allowed for retry"),
    enabled("stop"),
  ];
}

/**
 * Classifies retry in contract order: lifecycle, known classification, unsafe
 * reason, attempt cap, required changes, preferred checkpoint, then unchanged
 * configuration.
 */
export function classifyRetry(input: ClassifyRetryInput): RetryClassification {
  const { run, policy } = input;

  if (RUN_STATUS_CLASS[run.status] !== "terminal_failure") {
    return notApplicable();
  }

  if (input.classificationKnown === false) {
    return {
      retryability: "unknown",
      reason: "classification_unknown",
      retry_actions: stoppedActions("retry classification is not known"),
    };
  }

  const nonRetriableReason = [
    run.error?.code,
    run.exit_reason,
    run.retry_reason,
  ].find(
    (candidate): candidate is string =>
      candidate !== null &&
      candidate !== undefined &&
      policy.non_retriable_reasons.includes(candidate),
  );

  if (nonRetriableReason !== undefined) {
    return nonRetriable(
      nonRetriableReason,
      `failure reason is non-retriable: ${nonRetriableReason}`,
    );
  }

  if (run.attempt >= policy.max_attempts) {
    return nonRetriable(
      "max_attempts_reached",
      `maximum attempts reached: ${policy.max_attempts}`,
    );
  }

  const platformMismatch =
    !input.platformAllowed ||
    (policy.allowed_platforms.length > 0 &&
      !policy.allowed_platforms.includes(run.platform));
  const modelMismatch =
    !input.modelAllowed ||
    (policy.allowed_models.length > 0 &&
      !policy.allowed_models.includes(run.model));
  const humanApprovalMismatch =
    policy.requires_human_approval && !input.humanApprovalAvailable;

  if (platformMismatch || modelMismatch || humanApprovalMismatch) {
    const reason =
      platformMismatch && modelMismatch
        ? "configuration_not_allowed"
        : platformMismatch
          ? "platform_not_allowed"
          : modelMismatch
            ? "model_not_allowed"
            : "human_approval_required";

    return {
      retryability: "retriable_with_changes",
      reason,
      retry_actions: changedActions(input),
    };
  }

  const useCheckpoint =
    policy.prefer_checkpoint_resume && input.checkpointAvailable;
  return {
    retryability: "retriable",
    reason: useCheckpoint
      ? "checkpoint_resume_preferred"
      : "retry_same_configuration",
    retry_actions: retriableActions(input),
  };
}
