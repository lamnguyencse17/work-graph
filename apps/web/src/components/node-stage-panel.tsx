"use client";

import type { StageNode } from "@work-graph/contracts";
import { X } from "lucide-react";
import { useBoard } from "./board-context";
import { StageSettingsForm } from "./stage-settings";

export function NodeStagePanel({ stage }: { stage: StageNode }) {
  const board = useBoard();

  return (
    <aside
      className="node-inspector"
      aria-label={`Workspace for ${stage.title}`}
    >
      <header className="inspector-header">
        <div>
          <h2>{stage.title}</h2>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={() => board.selectNode(null)}
          aria-label="Close workspace"
        >
          <X size={18} />
        </button>
      </header>
      <StageSettingsForm
        stage={stage}
        onSaved={() => board.selectNode(null)}
        onDeleted={() => board.selectNode(null)}
      />
    </aside>
  );
}
