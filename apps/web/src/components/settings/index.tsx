"use client";

import { useState } from "react";
import { useBoard } from "../board-context";
import { DialogFrame } from "../create-dialogs";
import type { ProviderProfileSummary } from "@/lib/types";
import { BoardTab } from "./board-tab";
import { SettingsList } from "./executor-list";
import { ProviderProfileForm } from "./provider-form";

/** Which tab the dialog opens on. Only the toolbar calls it, with no tab. */
export type SettingsTab = "executors" | "board";

/**
 * One surface for both scopes. Executors is global — a profile is not owned by
 * a board — and This board edits the board's own defaults. A board that is not
 * open cannot be edited, so its tab states why instead of opening on nothing.
 */
export function SettingsDialog({
  onClose,
  initialTab,
}: {
  onClose: () => void;
  initialTab?: SettingsTab;
}) {
  const board = useBoard();
  // `!= null` also covers a context that has not loaded a graph at all.
  const boardOpen = board.graph != null;
  const [tab, setTab] = useState<SettingsTab>(() => {
    const wanted = initialTab ?? (boardOpen ? "board" : "executors");
    // A board tab that is disabled cannot be the one showing.
    return wanted === "board" && !boardOpen ? "executors" : wanted;
  });
  const [editing, setEditing] = useState<ProviderProfileSummary | "new" | null>(
    null,
  );

  const title =
    editing === null
      ? "Settings"
      : editing === "new"
        ? "Add provider profile"
        : "Edit provider profile";

  return (
    <DialogFrame title={title} onClose={onClose} wide>
      {editing !== null ? null : (
        <div className="settings-tabs" role="tablist" aria-label="Settings">
          <button
            type="button"
            role="tab"
            id="settings-tab-executors"
            aria-selected={tab === "executors"}
            aria-controls="settings-panel-executors"
            className={`settings-tab ${tab === "executors" ? "active" : ""}`}
            onClick={() => setTab("executors")}
          >
            Executors
          </button>
          <button
            type="button"
            role="tab"
            id="settings-tab-board"
            aria-selected={tab === "board"}
            aria-controls="settings-panel-board"
            className={`settings-tab ${tab === "board" ? "active" : ""}`}
            onClick={() => setTab("board")}
            disabled={!boardOpen}
            title={boardOpen ? undefined : "Open a board to edit its settings."}
          >
            This board
          </button>
        </div>
      )}
      {editing !== null ? (
        <ProviderProfileForm
          profile={editing === "new" ? undefined : editing}
          onCancel={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      ) : tab === "board" && boardOpen ? (
        <div
          role="tabpanel"
          id="settings-panel-board"
          aria-labelledby="settings-tab-board"
        >
          <BoardTab onClose={onClose} />
        </div>
      ) : (
        <div
          role="tabpanel"
          id="settings-panel-executors"
          aria-labelledby="settings-tab-executors"
        >
          <SettingsList
            profiles={board.profiles}
            onAdd={() => setEditing("new")}
            onEdit={setEditing}
            onClose={onClose}
          />
        </div>
      )}
    </DialogFrame>
  );
}
