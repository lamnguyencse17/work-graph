"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useBoard } from "../board-context";
import { ErrorList } from "../error-list";
import {
  describeError,
  profileUseCounts,
  type ErrorReport,
  type ProfileUseCounts,
} from "@/lib/errors";
import type { ProviderProfileSummary } from "@/lib/types";
import { platformLabel } from "@/lib/view-model";
import { naturalList, plural } from "@/lib/format";
import { useBodyFocus } from "../dialog-focus";

function inUseSentence(name: string, counts: ProfileUseCounts): string {
  const total = counts.board_count + counts.stage_count + counts.node_count;
  if (total === 0) {
    return `“${name}” is still in use: a run records it, so it stays until that run is gone.`;
  }
  const parts = [
    plural(counts.board_count, "board", "boards"),
    plural(counts.stage_count, "stage", "stages"),
    plural(counts.node_count, "task", "tasks"),
  ];
  return `“${name}” is still in use by ${naturalList(parts)}. Repoint those, then delete the profile again.`;
}

export function SettingsList({
  profiles,
  onAdd,
  onEdit,
  onClose,
}: {
  profiles: readonly ProviderProfileSummary[];
  onAdd: () => void;
  onEdit: (profile: ProviderProfileSummary) => void;
  onClose: () => void;
}) {
  const [deleting, setDeleting] = useState<ProviderProfileSummary | null>(null);
  const bodyRef = useBodyFocus<HTMLDivElement>();

  return (
    <div className="dialog-body settings-body" ref={bodyRef}>
      <p className="settings-intro">
        Provider profiles are global: every board can use them. A profile names
        a platform’s models, its reasoning effort, and the tools a run may use.
        Work runs only when a task resolves to a profile and a model.
      </p>
      {profiles.length === 0 ? (
        <div className="settings-empty" role="status">
          <h3>No provider profiles yet</h3>
          <p>
            Add a provider profile so a task can resolve an executor and run.
          </p>
        </div>
      ) : (
        <ul className="profile-list" aria-label="Provider profiles">
          {profiles.map((profile) => (
            <li key={profile.id} className="profile-row">
              <div className="profile-identity">
                <span className="profile-name">{profile.name}</span>
                <span className="profile-platform">
                  {platformLabel(profile.platform)}
                </span>
              </div>
              <div className="profile-actions">
                <button
                  type="button"
                  className="button secondary"
                  aria-label={`Edit ${profile.name}`}
                  onClick={() => onEdit(profile)}
                >
                  <Pencil size={13} aria-hidden="true" />
                  Edit
                </button>
                <button
                  type="button"
                  className="button secondary"
                  aria-label={`Delete ${profile.name}`}
                  onClick={() => setDeleting(profile)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  Delete
                </button>
              </div>
              <div className="profile-facts">
                <span>{plural(profile.models.length, "model", "models")}</span>
                <span>
                  Worker model:{" "}
                  {profile.role_defaults?.worker ?? "none — add one to run"}
                </span>
                {profile.models.some((model) => model.effort) ? (
                  <span>
                    Effort:{" "}
                    {profile.models
                      .filter((model) => model.effort)
                      .map((model) => `${model.id} ${model.effort}`)
                      .join(", ")}
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {deleting === null ? null : (
        <DeleteProfilePanel
          profile={deleting}
          onCancel={() => setDeleting(null)}
          onDeleted={() => setDeleting(null)}
        />
      )}
      <footer className="dialog-actions">
        <button type="button" className="button secondary" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="button primary"
          onClick={onAdd}
          data-dialog-initial-focus
        >
          <Plus size={15} aria-hidden="true" />
          Add profile
        </button>
      </footer>
    </div>
  );
}

function DeleteProfilePanel({
  profile,
  onCancel,
  onDeleted,
}: {
  profile: ProviderProfileSummary;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const board = useBoard();
  const [pending, setPending] = useState(false);
  const [counts, setCounts] = useState<ProfileUseCounts | null>(null);
  const [report, setReport] = useState<ErrorReport | null>(null);

  async function confirm() {
    setPending(true);
    setReport(null);
    try {
      await board.deleteProfile(profile.id);
      onDeleted();
    } catch (error) {
      const inUse = profileUseCounts(error);
      if (inUse !== null) setCounts(inUse);
      else setReport(describeError(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="profile-delete"
      role="group"
      aria-label={`Delete profile ${profile.name}`}
    >
      <p>
        Delete “{profile.name}”? Its models and tool permissions are removed.
        Runs that already started keep their own platform and model snapshot.
      </p>
      {counts === null ? null : (
        <p className="profile-delete-refusal" role="alert">
          {inUseSentence(profile.name, counts)}
        </p>
      )}
      {report === null ? null : <ErrorList report={report} />}
      <div className="dialog-actions">
        <button type="button" className="button secondary" onClick={onCancel}>
          {counts === null ? "Cancel" : "Keep profile"}
        </button>
        <button
          type="button"
          className="button danger"
          disabled={pending || counts !== null}
          onClick={() => void confirm()}
        >
          {pending ? "Deleting" : "Delete profile"}
        </button>
      </div>
    </div>
  );
}
