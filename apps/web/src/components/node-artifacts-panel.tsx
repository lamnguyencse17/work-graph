"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ArtifactVersion, WorkNode } from "@work-graph/contracts";
import { api } from "@/lib/api";
import { ArtifactPreview } from "./artifact-preview";

type NodeOutput = Awaited<ReturnType<typeof api.nodeOutput>>;
type Artifact = NodeOutput["artifacts"][number];

/**
 * One group per run that wrote a file, newest first.
 *
 * A name is rewritten by later runs, so the same file appears in several groups —
 * that is the point: the group says which run left that copy. A file with no
 * version rows predates versioning, and its artifact row still names the run that
 * wrote it; one with no run at all is listed last rather than dropped.
 */
function groupByRun(artifacts: readonly Artifact[]): {
  runId: number | null;
  files: { artifact: Artifact; version?: ArtifactVersion }[];
}[] {
  const groups = new Map<
    number | null,
    {
      runId: number | null;
      files: { artifact: Artifact; version?: ArtifactVersion }[];
    }
  >();
  const group = (runId: number | null) => {
    const existing = groups.get(runId);
    if (existing !== undefined) return existing;
    const created = {
      runId,
      files: [] as { artifact: Artifact; version?: ArtifactVersion }[],
    };
    groups.set(runId, created);
    return created;
  };
  for (const artifact of artifacts) {
    if (artifact.versions.length === 0) {
      group(artifact.run_id).files.push({ artifact });
      continue;
    }
    for (const version of artifact.versions) {
      group(version.run_id).files.push({ artifact, version });
    }
  }
  return [...groups.values()].sort((left, right) => {
    if (left.runId === null) return 1;
    if (right.runId === null) return -1;
    return right.runId - left.runId;
  });
}

/**
 * The files the card's runs left, grouped by the run that wrote each copy.
 *
 * This is its own tab because a file is read, not skimmed: a reader who opens a
 * review wants the whole width of the panel for it, with the run answers next
 * door rather than above.
 */
export function NodeArtifactsPanel({
  node,
  onQuote = null,
}: {
  node: WorkNode;
  /** Where a quoted copy goes; the workspace owns the request draft and the tab. */
  onQuote?: ((quote: string) => void) | null;
}) {
  const [output, setOutput] = useState<NodeOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    id: string;
    name: string;
    path: string;
    text: string | null;
    truncated: boolean;
    media_type: string;
  } | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setOutput(await api.nodeOutput(node.id));
      setError(null);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not read output.",
      );
    }
  }, [node.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = useCallback(async (artifact: Artifact, versionId?: string) => {
    try {
      // A version is one run's copy. Without one, the newest copy is what the
      // current artifact row points at.
      const content =
        versionId === undefined
          ? await api.artifactContent(artifact.id)
          : await api.artifactVersionContent(versionId);
      setPreview({
        id: versionId ?? artifact.id,
        name: artifact.name,
        path: artifact.path,
        text: content.text,
        truncated: content.truncated,
        media_type: content.media_type,
      });
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not read the file.",
      );
    }
  }, []);

  // A click that renders its result below the fold reads as a click that did
  // nothing. The preview arrives in the same viewport it was asked from.
  useEffect(() => {
    if (preview === null) return;
    previewRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [preview]);

  if (error !== null) {
    return (
      <p className="output-empty" role="alert">
        {error}
      </p>
    );
  }
  if (output === null) {
    return <p className="output-empty">Reading what this task produced…</p>;
  }

  const named = output.artifacts.filter((artifact) => artifact.size_bytes > 0);
  // Files grouped by the run that wrote them, newest run first. A name rewritten by
  // four runs read as four equal chips; grouped, the run a reader is looking at is
  // open and the older ones are one click away.
  const byRun = groupByRun(named);
  const empty = output.artifacts.filter(
    (artifact) => artifact.size_bytes === 0,
  );

  return (
    <div className="inspector-body output-body artifacts-body">
      <section aria-label="Artifacts" className="output-artifacts">
        <h3 className="output-heading">Files</h3>
        {output.artifacts.length === 0 ? (
          <p className="output-empty">
            No files. A run that writes into its workspace&rsquo;s artifacts
            directory shows them here.
          </p>
        ) : (
          <>
            <div className="output-file-groups">
              {byRun.map((group, index) => (
                <details
                  key={group.runId ?? "unrecorded"}
                  className="output-file-group"
                  open={index === 0}
                >
                  <summary className="output-file-group-summary">
                    <span className="output-file-group-run">
                      {group.runId === null
                        ? "Before versions"
                        : `Run #${group.runId}`}
                    </span>
                    <span className="output-file-group-meta">
                      {group.files.length}{" "}
                      {group.files.length === 1 ? "file" : "files"}
                      {/* The set is what leaves the card: a run's report, its probes
                          and its decision are read together, and one archive keeps
                          their names and their order. */}
                      {group.runId === null ? null : (
                        <a
                          className="output-file-group-download"
                          href={`/api/engine/runs/${group.runId}/artifacts/download`}
                          download={`run-${group.runId}-artifacts.zip`}
                        >
                          Download run
                        </a>
                      )}
                    </span>
                  </summary>
                  <ul className="output-file-list">
                    {group.files.map((entry) => {
                      const id = entry.version?.id ?? entry.artifact.id;
                      return (
                        <li
                          key={`${entry.artifact.id}-${id}`}
                          className="output-file-row"
                        >
                          <button
                            type="button"
                            className="output-file"
                            aria-pressed={preview?.id === id}
                            onClick={() =>
                              void open(entry.artifact, entry.version?.id)
                            }
                          >
                            <span className="output-file-name">
                              {entry.artifact.name}
                            </span>
                            <span className="output-file-meta">
                              {entry.version === undefined
                                ? formatBytes(entry.artifact.size_bytes)
                                : `v${entry.version.version} · ${formatBytes(entry.version.size_bytes)}`}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ))}
            </div>
            {empty.length === 0 ? null : (
              // An empty file is evidence of a failed fetch, not a deliverable;
              // it is stated once rather than listed as a row worth opening.
              <p className="output-empty output-file-empty">
                {empty.length} empty {empty.length === 1 ? "file" : "files"}:{" "}
                {empty.map((artifact) => artifact.name).join(", ")}
              </p>
            )}
          </>
        )}
        {preview === null ? null : preview.text === null ? (
          <div className="output-preview" ref={previewRef}>
            <p className="output-empty">
              A binary file. Its path is on this task&rsquo;s workspace.
            </p>
          </div>
        ) : (
          <div ref={previewRef}>
            <ArtifactPreview
              name={preview.name}
              path={preview.path}
              text={preview.text}
              truncated={preview.truncated}
              onQuote={onQuote}
            />
          </div>
        )}
      </section>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
