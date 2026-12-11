import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, open, readdir } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import type { ArtifactRecord } from "../types";
import type { WorkflowMetadataRepository } from "../workflow/repository";

/**
 * Where a run leaves what it produced. The brief points the agent at its
 * workspace and the convention that grew out of it is `artifacts/`; the engine
 * reads that directory back so a deliverable has a home in the graph instead of
 * a path in a sentence.
 */
const ARTIFACT_DIR = "artifacts";
/** A run cannot turn its own directory into a filing cabinet. */
const MAX_FILES = 50;
const MAX_DEPTH = 3;
const MAX_BYTES = 2 * 1024 * 1024;
/** Bounded read for the preview; a bigger file is reported, not served whole. */
export const ARTIFACT_PREVIEW_MAX_BYTES = 256 * 1024;

const MEDIA_TYPES: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".yml": "application/yaml",
  ".yaml": "application/yaml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".pdf": "application/pdf",
};

export interface RegisterRunArtifactsInput {
  readonly workspacePath: string;
  /**
   * Where a version's own copy is kept. Every run of a card writes into the same
   * workspace, so a version row that pointed at the run's file would serve the
   * newest bytes under an older run's number; the copy is what makes it history.
   */
  readonly versionsRoot: string;
  readonly boardId: string;
  readonly nodeId: string;
  readonly runId: number;
  readonly workflow: WorkflowMetadataRepository;
  readonly now: string;
  /**
   * A caller that can group writes. The artifact row and its version are one
   * fact about one file, so a failure between them would leave a row pointing at
   * history that does not exist.
   */
  readonly transaction?: <T>(run: () => T) => T;
}

interface FoundFile {
  readonly name: string;
  readonly path: string;
  readonly size: number;
}

/**
 * Records every file the run left in `<workspace>/artifacts`. Re-registering a
 * name that already exists updates it in place — a retry that rewrites its
 * review should not collide with the first attempt's row — and the run that
 * wrote it last owns the row.
 */
export async function registerRunArtifacts(
  input: RegisterRunArtifactsInput,
): Promise<ArtifactRecord[]> {
  const root = join(input.workspacePath, ARTIFACT_DIR);
  const files = await listArtifactFiles(root);

  const existing = new Map(
    input.workflow
      .listArtifacts({ nodeId: input.nodeId })
      .map((artifact) => [artifact.name, artifact]),
  );

  const written: ArtifactRecord[] = [];
  for (const file of files) {
    const previous = existing.get(file.name);
    const record: ArtifactRecord = {
      id: previous?.id ?? `artifact_${randomUUID()}`,
      board_id: input.boardId,
      node_id: input.nodeId,
      run_id: input.runId,
      name: file.name,
      path: file.path,
      media_type: mediaTypeFor(file.path),
      size_bytes: file.size,
      status: "available",
      created_at: previous?.created_at ?? input.now,
    };
    const stored =
      previous === undefined
        ? input.workflow.createArtifact(record)
        : input.workflow.updateArtifact(record);
    // The current row moves to this run; the version keeps this run's bytes, so a
    // later run that rewrites the same name cannot change what v1 served.
    const copy = await keepVersionCopy({
      versionsRoot: input.versionsRoot,
      nodeId: input.nodeId,
      runId: input.runId,
      name: stored.name,
      source: file.path,
    });
    const writeVersion = () =>
      input.workflow.recordArtifactVersion({
        id: `artifactv_${randomUUID()}`,
        artifact_id: stored.id,
        node_id: stored.node_id,
        run_id: input.runId,
        name: stored.name,
        path: copy,
        media_type: stored.media_type,
        size_bytes: stored.size_bytes,
        created_at: input.now,
      });
    if (input.transaction === undefined) writeVersion();
    else input.transaction(writeVersion);
    written.push(stored);
  }
  return written;
}

/**
 * Copies the file into `<versionsRoot>/<node>/run-<id>/<name>`. One run and name
 * keeps one copy — re-registering the same run overwrites its own entry — and the
 * name's nested path is mirrored so two files of the same name stay apart.
 */
async function keepVersionCopy(input: {
  readonly versionsRoot: string;
  readonly nodeId: string;
  readonly runId: number;
  readonly name: string;
  readonly source: string;
}): Promise<string> {
  const safe = (value: string) => value.replace(/[^a-zA-Z0-9._-]/g, "_");
  const destination = join(
    input.versionsRoot,
    safe(input.nodeId),
    `run-${input.runId}`,
    ...input.name.split("/").map(safe),
  );
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await copyFile(input.source, destination);
  return destination;
}

async function listArtifactFiles(
  root: string,
  found: FoundFile[] = [],
  base = root,
  depth = 0,
): Promise<FoundFile[]> {
  if (depth > MAX_DEPTH) return found;
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    // No artifacts directory is the common case, not an error.
    return found;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (found.length >= MAX_FILES) break;
    if (entry.name.startsWith(".")) continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await listArtifactFiles(path, found, base, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    const stats = await lstat(path).catch(() => null);
    if (stats === null || stats.size > MAX_BYTES) continue;
    found.push({
      name: relative(base, path).split(sep).join("/"),
      path,
      size: stats.size,
    });
  }
  return found;
}

/** Whether the preview should carry text rather than only the file's facts. */
export function isTextualMediaType(mediaType: string): boolean {
  return (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/yaml"
  );
}

function mediaTypeFor(path: string): string {
  return MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

export async function readArtifactPreview(
  path: string,
): Promise<{ readonly text: string; readonly truncated: boolean } | null> {
  const stats = await lstat(path).catch(() => null);
  if (stats === null || !stats.isFile()) return null;
  // Bounded at the read, not after it: a file that grew after registration is the
  // one case where reading it whole would allocate whatever it became.
  const handle = await open(path, "r").catch(() => null);
  if (handle === null) return null;
  try {
    const buffer = Buffer.alloc(
      Math.min(stats.size, ARTIFACT_PREVIEW_MAX_BYTES + 1),
    );
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
    const slice = buffer.subarray(
      0,
      Math.min(bytesRead, ARTIFACT_PREVIEW_MAX_BYTES),
    );
    return {
      text: slice.toString("utf8"),
      truncated: bytesRead > ARTIFACT_PREVIEW_MAX_BYTES,
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
