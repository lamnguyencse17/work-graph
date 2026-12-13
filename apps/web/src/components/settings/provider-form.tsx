"use client";

import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";
import {
  providerEffortSchema,
  type FilesystemScope,
  type ProviderEffort,
  type ProviderRoleDefaults,
  type ProviderRoleEfforts,
  type ToolPermissions,
} from "@work-graph/contracts";
import { useBoard } from "../board-context";
import { ErrorList } from "../error-list";
import { describeError, type ErrorReport } from "@/lib/errors";
import type {
  CreateProviderProfileInput,
  ProviderProfileSummary,
  UpdateProviderProfileInput,
} from "@/lib/types";
import {
  DOCUMENTED_EFFORT_LEVELS,
  PLATFORM_OPTIONS,
  platformLabel,
} from "@/lib/view-model";
import { naturalList, parseList, parseModels, plural } from "@/lib/format";
import { usePlatformDetection } from "./use-platform-detection";
import { ModelPicker } from "../model-picker";
import { useBodyFocus } from "../dialog-focus";

const ROLE_FIELDS: ReadonlyArray<{
  key: keyof ProviderRoleDefaults;
  label: string;
  hint: string;
}> = [
  {
    key: "worker",
    label: "Worker model",
    hint: "What a task runs on when this profile is chosen.",
  },
  {
    key: "orchestrator",
    label: "Orchestrator model",
    hint: "Used for planning and delegation runs.",
  },
  {
    key: "reviewer",
    label: "Reviewer model",
    hint: "Used for an independent review run.",
  },
];

const FILESYSTEM_OPTIONS: ReadonlyArray<{
  value: FilesystemScope;
  label: string;
}> = [
  {
    value: "workspace",
    label: "Workspace — read and write the task workspace",
  },
  { value: "read_only", label: "Read only — inspect files, change nothing" },
  { value: "none", label: "None — no filesystem access" },
];

/**
 * A level the contract accepts, or null for "the model's own".
 *
 * The select offers the platform's advertised levels, which come from a CLI and
 * are plain strings. The request body is typed by the schema the engine
 * validates, so a level the contract does not know is a payload the engine would
 * refuse: reading the choice through that schema keeps the two in one place.
 */
function contractEffort(value: string | undefined): ProviderEffort | null {
  if (value === undefined) return null;
  const parsed = providerEffortSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function ProviderProfileForm({
  profile,
  onCancel,
  onSaved,
}: {
  profile?: ProviderProfileSummary | undefined;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const board = useBoard();
  const [platform, setPlatform] = useState<ProviderProfileSummary["platform"]>(
    profile?.platform ?? "hermes",
  );
  const [name, setName] = useState(profile?.name ?? "");
  const [modelsText, setModelsText] = useState(
    profile?.models.map((model) => model.id).join("\n") ?? "",
  );
  const [roles, setRoles] = useState<ProviderRoleDefaults>({
    worker: profile?.role_defaults?.worker ?? null,
    orchestrator: profile?.role_defaults?.orchestrator ?? null,
    reviewer: profile?.role_defaults?.reviewer ?? null,
  });
  // Effort follows the role: the same model can think harder as an orchestrator
  // than as a worker, so the level is chosen where the role is.
  const [roleEfforts, setRoleEfforts] = useState<ProviderRoleEfforts>({
    worker: profile?.role_efforts?.worker ?? null,
    orchestrator: profile?.role_efforts?.orchestrator ?? null,
    reviewer: profile?.role_efforts?.reviewer ?? null,
  });
  const [addedModel, setAddedModel] = useState("");
  // Effort belongs to a model, so the form holds one level per id. A profile that
  // carried a single global level seeds each of its models with it: saving moves
  // the setting where it was always meant to be.
  const [efforts, setEfforts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (profile?.models ?? []).map((model) => [
        model.id,
        model.effort ?? profile?.effort ?? "",
      ]),
    ),
  );
  // What the platform advertises only arrives from detection; until then the
  // levels its CLI documents are offered, matching the contract's table.
  const [effortLevels, setEffortLevels] = useState<string[]>(
    DOCUMENTED_EFFORT_LEVELS[platform],
  );
  const [filesystemScope, setFilesystemScope] = useState<FilesystemScope>(
    profile?.tool_permissions?.filesystem_scope ?? "workspace",
  );
  const [networkAccess, setNetworkAccess] = useState(
    profile?.tool_permissions?.network_access ?? false,
  );
  const [allowedText, setAllowedText] = useState(
    profile?.tool_permissions?.allowed_tools.join(", ") ?? "",
  );
  const [deniedText, setDeniedText] = useState(
    profile?.tool_permissions?.denied_tools.join(", ") ?? "",
  );
  const [pending, setPending] = useState(false);
  const [report, setReport] = useState<ErrorReport | null>(null);
  const hintBase = useId();
  const modelsId = useId();
  const formRef = useBodyFocus<HTMLFormElement>();
  const creating = profile === undefined;
  const detection = usePlatformDetection({
    // A new profile starts from what the machine can run; an existing one keeps
    // its own list untouched and only learns each model's provider.
    onModels: (ids) => {
      if (!creating) return;
      setModelsText((typed) =>
        [...new Set([...ids, ...parseModels(typed)])].join("\n"),
      );
    },
    onEffortLevels: (levels) => {
      setEffortLevels(levels);
      setEfforts((current) =>
        Object.fromEntries(
          Object.entries(current).map(([id, level]) => [
            id,
            level === "" || levels.includes(level) ? level : "",
          ]),
        ),
      );
    },
  });

  // Nobody should have to type a model id or press a button: opening the form —
  // to create or to edit — asks the engine once, and a new profile takes what it
  // answers. An existing profile keeps its own models and only gains the
  // providers the answer knows, so editing never grows the list to 73 entries.
  const askedFor = useRef<string | null>(null);
  const ask = useRef(detection.detect);
  ask.current = detection.detect;
  useEffect(() => {
    // Once per platform: switching platform asks about the new one, because the
    // models belong to the CLI, not to the profile.
    if (askedFor.current === platform) return;
    askedFor.current = platform;
    void ask.current(platform, true);
  }, [platform]);

  // Model ids keep their order and duplicates so a repeated id is reported
  // rather than silently collapsed; the engine refuses the duplicate too.
  const models = parseModels(modelsText);
  const detectedProviders: Record<string, string> = Object.fromEntries(
    detection.models.flatMap((model) =>
      model.provider === null ? [] : [[model.id, model.provider]],
    ),
  );
  const uniqueModels = [...new Set(models)];
  // The pickers offer what this machine can run, not only what the profile happens
  // to have stored: the same CLI answers for every profile of that platform, so a
  // second profile must not look emptier than the first. A model that is only
  // stored (detection missed it) keeps the provider the profile recorded.
  const pickable = [
    ...detection.models.map((model) => ({
      id: model.id,
      provider: model.provider,
    })),
    ...uniqueModels.map((id) => ({
      id,
      provider:
        detectedProviders[id] ??
        profile?.models.find((model) => model.id === id)?.provider ??
        null,
    })),
  ].filter(
    (model, index, all) =>
      all.findIndex((other) => other.id === model.id) === index,
  );
  const duplicateModel = uniqueModels.length !== models.length;
  const allowed = parseList(allowedText);
  const denied = parseList(deniedText);
  const overlapping = denied.filter((tool) => allowed.includes(tool));
  const canSubmit =
    name.trim().length > 0 &&
    models.length > 0 &&
    !duplicateModel &&
    overlapping.length === 0;
  // A level a stored model names but the platform does not advertise stays
  // offered, so editing a profile cannot silently drop its setting.
  const effortOptions = [
    ...new Set([...effortLevels, ...Object.values(efforts).filter(Boolean)]),
  ];

  /** Every path that changes the chosen models goes through here, so a role that
   * names a model the person just removed is cleared in the same step. */
  function applyModels(ids: readonly string[]): void {
    const unique = [...new Set(ids)];
    setModelsText(unique.join("\n"));
    const kept = new Set(unique);
    setRoles((current) => ({
      worker:
        current.worker !== null && kept.has(current.worker)
          ? current.worker
          : null,
      orchestrator:
        current.orchestrator !== null && kept.has(current.orchestrator)
          ? current.orchestrator
          : null,
      reviewer:
        current.reviewer !== null && kept.has(current.reviewer)
          ? current.reviewer
          : null,
    }));
  }

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !canSubmit) return;
    setPending(true);
    setReport(null);
    const toolPermissions: ToolPermissions = {
      allowed_tools: allowed,
      denied_tools: denied,
      filesystem_scope: filesystemScope,
      network_access: networkAccess,
    };
    const shared = {
      name: name.trim(),
      models: models.map((id) => ({
        id,
        effort: contractEffort(efforts[id]),
        // Detection knows where an id came from; a hand-typed one does not.
        provider: detectedProviders[id] ?? null,
      })),
      role_defaults: roles,
      role_efforts: roleEfforts,
      tool_permissions: toolPermissions,
      // Retired in favour of the per-model level; cleared so a stale global value
      // cannot reapply itself to every model.
      effort: null,
    };
    try {
      if (profile === undefined) {
        const input: CreateProviderProfileInput = { platform, ...shared };
        await board.createProfile(input);
      } else {
        const input: UpdateProviderProfileInput = shared;
        await board.updateProfile(profile.id, input);
      }
      onSaved();
    } catch (error) {
      setReport(describeError(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      ref={formRef}
      className="dialog-body profile-form"
      onSubmit={(event) => {
        void submit(event);
      }}
      aria-label={
        profile === undefined ? "Add provider profile" : "Edit provider profile"
      }
    >
      {profile === undefined ? (
        <label>
          Platform
          <select
            value={platform}
            onChange={(event) => {
              const next = event.currentTarget
                .value as ProviderProfileSummary["platform"];
              setPlatform(next);
              setEfforts({});
              detection.reset(next);
            }}
            data-dialog-initial-focus
          >
            {PLATFORM_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="profile-platform-locked">
          Platform: <strong>{platformLabel(profile.platform)}</strong> — fixed
          once the profile is created.
        </p>
      )}
      <label>
        Name
        <input
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          required
          data-dialog-initial-focus={profile === undefined ? undefined : true}
        />
      </label>
      <div className="model-field">
        {/* No model list to curate: the role pickers below show exactly the models
            this profile can run, grouped by where they come from. */}
        <p className="field-hint" id={modelsId}>
          {detection.detecting
            ? `Asking the engine which ${platformLabel(platform)} models this machine can run.`
            : detection.models.length > 0
              ? `Reading ${plural(detection.models.length, "model", "models")} this machine can run, below.`
              : "Pick a model for each role below."}
        </p>
        {detection.models.length > 0 ? null : (
          <div className="model-add">
            <input
              aria-label="Add a model the search missed"
              placeholder="Add a model the search missed"
              value={addedModel}
              onChange={(event) => setAddedModel(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                const id = addedModel.trim();
                if (id === "") return;
                applyModels([...models, id]);
                setAddedModel("");
              }}
            />
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                const id = addedModel.trim();
                if (id === "") return;
                applyModels([...models, id]);
                setAddedModel("");
              }}
            >
              Add
            </button>
          </div>
        )}
      </div>
      {models.length === 0 ? (
        <p className="field-hint">At least one model id is required.</p>
      ) : null}
      {duplicateModel ? (
        <p className="field-error" role="alert">
          Model ids must be unique.
        </p>
      ) : null}
      {detection.error === null ? null : (
        <p className="field-error" role="alert">
          Detection failed: {detection.error} You can still add a model by name.
        </p>
      )}
      {detection.note === null ? null : (
        <p className="field-hint" role="status">
          {detection.note}
        </p>
      )}
      <div className="role-grid">
        {ROLE_FIELDS.map((field) => {
          const fieldId = `${hintBase}-${field.key}`;
          const value = roles[field.key] ?? "";
          return (
            <div className="role-field" key={field.key}>
              {uniqueModels.length === 0 ? (
                <label htmlFor={fieldId}>{field.label}</label>
              ) : null}
              {uniqueModels.length === 0 ? (
                <input
                  id={fieldId}
                  aria-describedby={`${fieldId}-hint`}
                  value={value}
                  placeholder="Model id"
                  onChange={(event) =>
                    setRoles((current) => ({
                      ...current,
                      [field.key]: event.currentTarget.value || null,
                    }))
                  }
                />
              ) : (
                <ModelPicker
                  label={field.label}
                  hint={field.hint}
                  value={value === "" ? null : value}
                  models={pickable}
                  onChange={(next) => {
                    // A role can only run a model the profile carries, so picking
                    // one from the machine's list puts it in the profile too.
                    if (next !== null && !uniqueModels.includes(next)) {
                      applyModels([...models, next]);
                    }
                    setRoles((current) => ({
                      ...current,
                      [field.key]: next,
                    }));
                  }}
                  emptyLabel="No default"
                  groupFallback={platformLabel(platform)}
                />
              )}
              <label className="role-effort">
                <span>Effort</span>
                <select
                  aria-label={`${field.label} effort`}
                  value={roleEfforts[field.key] ?? ""}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    setRoleEfforts((current) => ({
                      ...current,
                      [field.key]: next === "" ? null : next,
                    }));
                  }}
                >
                  <option value="">The model&apos;s own</option>
                  {effortOptions.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          );
        })}
      </div>
      <label>
        Filesystem scope
        <select
          value={filesystemScope}
          onChange={(event) =>
            setFilesystemScope(event.currentTarget.value as FilesystemScope)
          }
        >
          {FILESYSTEM_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={networkAccess}
          onChange={(event) => setNetworkAccess(event.currentTarget.checked)}
        />
        Allow network access
      </label>
      <label>
        Allowed tools (comma or line separated)
        <textarea
          rows={2}
          value={allowedText}
          onChange={(event) => setAllowedText(event.currentTarget.value)}
        />
      </label>
      <label>
        Denied tools (comma or line separated)
        <textarea
          rows={2}
          value={deniedText}
          onChange={(event) => setDeniedText(event.currentTarget.value)}
        />
      </label>
      {overlapping.length === 0 ? null : (
        <p className="field-error" role="alert">
          {naturalList(overlapping.map((tool) => `“${tool}”`))} cannot be both
          allowed and denied.
        </p>
      )}
      {report === null ? null : <ErrorList report={report} />}
      <footer className="dialog-actions">
        <button type="button" className="button secondary" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="button primary"
          disabled={pending || !canSubmit}
        >
          {pending
            ? profile === undefined
              ? "Adding"
              : "Saving"
            : profile === undefined
              ? "Add profile"
              : "Save profile"}
        </button>
      </footer>
    </form>
  );
}
