"use client";

import type { RetryPolicy, WorkNode } from "@work-graph/contracts";
import type { UpdateNodeInput } from "@/lib/types";
import type { ProviderProfileSummary } from "@/lib/types";
import { ModelPicker } from "./model-picker";
import { PLATFORM_OPTIONS } from "@/lib/view-model";

/**
 * The five choices a work node can make for itself instead of inheriting them
 * from its stage. It holds no state: the panel owns the draft, and every field
 * reports the patch it wants, so a node's saved values and its unsaved draft
 * cannot drift apart in two places.
 */
export function StageOverrideFields({
  draft,
  onChange,
  profiles,
  reviewerProfiles,
  models,
  inheritedRetryPolicy,
  onUseInherited,
}: {
  draft: UpdateNodeInput;
  onChange: (patch: Partial<UpdateNodeInput>) => void;
  profiles: readonly ProviderProfileSummary[];
  reviewerProfiles: readonly ProviderProfileSummary[];
  /** The chosen profile's models, with the provider each one comes from. */
  models: ProviderProfileSummary["models"];
  inheritedRetryPolicy: RetryPolicy;
  onUseInherited: () => void;
}) {
  return (
    <>
      <p className="override-disclosure">
        This work node overrides its stage policy. Save to persist the override,
        or return to the inherited policy.
      </p>
      <label>
        Platform
        <select
          value={draft.executor_platform ?? ""}
          onChange={(event) =>
            // A new platform invalidates the profile and model chosen on the
            // previous one, so both are cleared with it.
            onChange({
              executor_platform: event.currentTarget
                .value as WorkNode["executor_platform"],
              executor_profile_id: null,
              model_override: null,
            })
          }
        >
          <option value="">Unassigned</option>
          {PLATFORM_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Executor profile
        <select
          value={draft.executor_profile_id ?? ""}
          onChange={(event) =>
            onChange({
              executor_profile_id: event.currentTarget.value || null,
              model_override: null,
            })
          }
        >
          <option value="">Unassigned</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
      </label>
      <ModelPicker
        label="Model"
        value={draft.model_override ?? null}
        models={models}
        onChange={(next) => onChange({ model_override: next })}
        emptyLabel="Profile default"
        groupFallback={
          profiles.find((profile) => profile.id === draft.executor_profile_id)
            ?.name ?? "This profile"
        }
      />
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={draft.review_required ?? false}
          onChange={(event) =>
            onChange({ review_required: event.currentTarget.checked })
          }
        />
        Separate reviewer required
      </label>
      <label>
        Reviewer profile
        <select
          value={draft.reviewer_profile_id ?? ""}
          onChange={(event) =>
            onChange({ reviewer_profile_id: event.currentTarget.value || null })
          }
        >
          <option value="">Unassigned</option>
          {reviewerProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Maximum attempts
        <input
          type="number"
          min={0}
          value={draft.retry_policy?.max_attempts ?? 0}
          onChange={(event) =>
            onChange({
              retry_policy: {
                ...inheritedRetryPolicy,
                max_attempts: Number(event.currentTarget.value),
              },
            })
          }
          required
        />
      </label>
      <button
        type="button"
        className="button secondary"
        onClick={onUseInherited}
      >
        Use inherited policy
      </button>
    </>
  );
}
