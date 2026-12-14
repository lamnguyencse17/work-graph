import { readFile } from "node:fs/promises";
import type { Event } from "@work-graph/contracts";
import type { FastifyInstance, FastifyReply } from "fastify";
import { buildZip } from "../../runtime/zip";
import type { GraphRepository } from "../../graph/repository";
import type { NodeTransition, RunRepository } from "../../runs/repository";
import {
  isTextualMediaType as isTextual,
  readArtifactPreview,
} from "../../runtime/artifacts";
import type { WorkflowMetadataRepository } from "../../workflow/repository";
import { HttpError, notFound } from "../errors";
import { idParamsSchema, parseInput, runIdParamsSchema } from "../schemas";

export interface ArtifactRouteDeps {
  graph: GraphRepository;
  workflow: WorkflowMetadataRepository;
  runs: RunRepository;
}

/**
 * What a run produced, addressed by the graph rather than by a path on disk. The
 * list is what the task surface shows; the content route is what a reader opens
 * when the name is not enough.
 */
/**
 * The state a card was in at an instant, read from its moves: the destination of
 * the last move before that instant, or — for a run older than every move — the
 * state the first move left. A reviewer run started before the card advanced
 * belongs to the lane it was started in.
 */
function stateAt(
  moves: readonly NodeTransition[],
  instant: string,
): string | null {
  let state: string | null = null;
  for (const move of moves) {
    if (move.created_at > instant) break;
    state = move.to_state;
  }
  return state ?? moves[0]?.from_state ?? null;
}

/**
 * The last thing a run said. A completed run records it as its summary; a run
 * that stopped short publishes it as its final delta instead, and that text is
 * the deliverable it managed to produce.
 */
function answerOf(
  runId: number,
  deps: ArtifactRouteDeps,
): { readonly summary: string | null; readonly final_text: string | null } {
  const summary = deps.runs.completionSummary(runId);
  const text = lastAssistantText(deps.runs.listRunEvents(runId));
  return { summary, final_text: summary ?? text };
}

function lastAssistantText(events: readonly Event[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type !== "assistant.message.delta") continue;
    const payload = event.payload as { readonly text?: unknown };
    if (typeof payload.text === "string" && payload.text.trim() !== "") {
      return payload.text;
    }
  }
  return null;
}

export function registerArtifactRoutes(
  app: FastifyInstance,
  deps: ArtifactRouteDeps,
): void {
  app.get("/api/nodes/:id/artifacts", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const node = deps.graph.getNode(id);
    if (node === null) throw notFound("node", id);
    return {
      // Named order, not insertion order: the list is read as an index of what
      // the task produced, and a retry must not reshuffle it.
      artifacts: deps.workflow
        .listArtifacts({ nodeId: id })
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((artifact) => ({
          id: artifact.id,
          node_id: artifact.node_id,
          run_id: artifact.run_id,
          name: artifact.name,
          media_type: artifact.media_type,
          size_bytes: artifact.size_bytes,
          status: artifact.status,
          created_at: artifact.created_at,
        })),
    };
  });

  /**
   * What the task has produced across its runs: each attempt with the answer it
   * ended on, and the files those runs left. A stage-by-stage reader wants the
   * verdict and the deliverable in one place, not a console to scroll.
   */
  app.get("/api/nodes/:id/output", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const node = deps.graph.getNode(id);
    if (node === null) throw notFound("node", id);
    const column = deps.graph.getStageColumn(node.stage_node_id ?? "");
    const columns = deps.graph.listStageColumns(node.board_id);
    const nameOfState = (state: string | null): string | null => {
      if (state === null) return null;
      return (
        columns.find((candidate) => candidate.workflow_state === state)?.name ??
        state
      );
    };
    const moves = deps.runs.listTransitions(id);
    const runs = deps.runs.listRuns(id).map((run) => ({
      run,
      // Where this run happened, not where the card sits now: a run that finished
      // in Intake must not be labelled with the lane its own completion moved it to.
      stage: {
        name:
          nameOfState(stateAt(moves, run.created_at)) ??
          (column === null ? null : column.name),
      },
      answer: answerOf(run.id, deps),
    }));
    // Every copy, so the Output tab can say which run wrote the file being read
    // instead of only the newest one. Version numbers count within a name.
    const versionsByName = new Map<
      string,
      {
        id: string;
        run_id: number;
        version: number;
        size_bytes: number;
        media_type: string;
        created_at: string;
      }[]
    >();
    for (const version of deps.workflow.listArtifactVersions(id)) {
      const list = versionsByName.get(version.name) ?? [];
      list.push({
        id: version.id,
        run_id: version.run_id,
        version: list.length + 1,
        size_bytes: version.size_bytes,
        media_type: version.media_type,
        created_at: version.created_at,
      });
      versionsByName.set(version.name, list);
    }
    const artifacts = deps.workflow
      .listArtifacts({ nodeId: id })
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((artifact) => ({
        id: artifact.id,
        run_id: artifact.run_id,
        name: artifact.name,
        // The copy's own path: the panel quotes it so the next run reads the file
        // rather than a pasted copy of it.
        path: artifact.path,
        media_type: artifact.media_type,
        size_bytes: artifact.size_bytes,
        status: artifact.status,
        versions: versionsByName.get(artifact.name) ?? [],
      }));
    return {
      node_id: id,
      stage: column === null ? null : { id: column.id, name: column.name },
      runs,
      artifacts,
    };
  });

  /**
   * One run's copy of a file. The current row is the newest; this is how an older
   * copy stays readable once a later run rewrote the same name.
   */
  /**
   * Every file one run left, as one archive. A card is read by the run, so a person
   * who takes the work away takes the set the run produced — its report, its probes,
   * its decision — rather than opening six rows one at a time.
   */
  app.get("/api/runs/:id/artifacts/download", async (request, reply) => {
    const { id } = parseInput(runIdParamsSchema, request.params);
    const run = deps.runs.getRun(id);
    if (run === null) throw notFound("run", String(id));

    const versions = deps.workflow
      .listArtifactVersions(run.node_id)
      .filter((version) => version.run_id === run.id);
    // A run older than versioning left artifact rows only; its own copies are the
    // rows that name it.
    const files =
      versions.length > 0
        ? versions
        : deps.workflow.listArtifacts({ runId: run.id });

    const entries: { name: string; bytes: Buffer }[] = [];
    for (const file of files) {
      try {
        entries.push({
          name: `run-${run.id}/${file.name}`,
          bytes: await readFile(file.path),
        });
      } catch {
        // A file that is gone is left out rather than failing the archive; the
        // response says how many it carried so the reader can tell.
      }
    }

    if (entries.length === 0) {
      throw new HttpError(
        410,
        "ARTIFACT_UNAVAILABLE",
        `Run ${run.id} left no file that is still on disk.`,
      );
    }

    const archive = buildZip(entries, new Date(run.created_at));
    return reply
      .header("content-type", "application/zip")
      .header(
        "content-disposition",
        `attachment; filename="run-${run.id}-artifacts.zip"`,
      )
      .send(archive);
  });

  /**
   * The whole file, as an attachment. The content route is a preview bounded for a
   * panel; a person who takes the artifact away to do the work outside the flow
   * needs the bytes and the name they had on disk.
   */
  app.get("/api/artifacts/:id/download", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const artifact = deps.workflow.getArtifact(id);
    if (artifact === null) throw notFound("artifact", id);
    return downloadOf(id, artifact, reply);
  });

  app.get("/api/artifact-versions/:id/download", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const version = deps.workflow.getArtifactVersion(id);
    if (version === null) throw notFound("artifact version", id);
    return downloadOf(id, version, reply);
  });

  app.get("/api/artifact-versions/:id/content", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const version = deps.workflow.getArtifactVersion(id);
    if (version === null) throw notFound("artifact version", id);
    return contentOf(id, version);
  });

  app.get("/api/artifacts/:id/content", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const artifact = deps.workflow.getArtifact(id);
    if (artifact === null) throw notFound("artifact", id);
    if (artifact.status !== "available") {
      throw new HttpError(
        410,
        "ARTIFACT_UNAVAILABLE",
        `Artifact ${id} is no longer on disk.`,
      );
    }
    return contentOf(id, artifact);
  });

  async function downloadOf(
    id: string,
    file: {
      readonly name: string;
      readonly media_type: string;
      readonly path: string;
    },
    reply: FastifyReply,
  ) {
    let bytes: Buffer;
    try {
      bytes = await readFile(file.path);
    } catch {
      throw new HttpError(
        410,
        "ARTIFACT_UNAVAILABLE",
        `Artifact ${id} is no longer on disk.`,
      );
    }
    // The name is the one the run gave the file, quoted and stripped of anything
    // that would end the header early.
    const name = file.name.replace(/[\r\n"]/g, "_");
    return reply
      .header("content-type", file.media_type)
      .header("content-disposition", `attachment; filename="${name}"`)
      .send(bytes);
  }

  /**
   * A file's text, bounded. An artifact and a version differ only in which row
   * names the file, so the read, the bound and the response shape live here once.
   */
  async function contentOf(
    id: string,
    file: {
      readonly id: string;
      readonly name: string;
      readonly media_type: string;
      readonly size_bytes: number;
      readonly path: string;
    },
  ) {
    const preview = await readArtifactPreview(file.path);
    if (preview === null) {
      throw new HttpError(
        410,
        "ARTIFACT_UNAVAILABLE",
        `Artifact ${id} is no longer on disk.`,
      );
    }
    const textual = isTextual(file.media_type);
    return {
      id: file.id,
      name: file.name,
      media_type: file.media_type,
      size_bytes: file.size_bytes,
      text: textual ? preview.text : null,
      truncated: textual ? preview.truncated : false,
    };
  }
}
