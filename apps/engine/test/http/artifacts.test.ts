import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { GraphRepository } from "../../src/graph/repository";
import { buildServer } from "../../src/http/server";
import { registerRunArtifacts } from "../../src/runtime/artifacts";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let workflow: WorkflowMetadataRepository;
let workspace: string;
let nodeId: string;
let boardId: string;
let profileId: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-artifacts-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  workflow = new WorkflowMetadataRepository(database);
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
  });
  await app.ready();

  const board = await request("POST", "/api/boards", {
    name: "Artifacts",
    goal: "Read what a run wrote",
    template: "scratch",
  });
  boardId = (board.json() as { id: string }).id;
  const stage = graph
    .listStageColumns(boardId)
    .find((column) => column.workflow_state === "done");
  const node = await request("POST", "/api/nodes", {
    board_id: boardId,
    kind: "work",
    stage_node_id: stage?.id,
    title: "Review an epic",
  });
  nodeId = (node.json() as { id: string }).id;
  const profile = await request("POST", "/api/provider-profiles", {
    platform: "claude",
    name: "Artifacts",
    models: [{ id: "sonnet" }],
    role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    effort: "medium",
  });
  expect(profile.status).toBe(201);
  profileId = (profile.json() as { id: string }).id;
  workspace = join(directory, "workspace");
  mkdirSync(join(workspace, "artifacts"), { recursive: true });
  workflow.createWorkspace({
    id: "ws_1",
    board_id: boardId,
    node_id: nodeId,
    path: workspace,
    status: "active",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
});

afterEach(async () => {
  await app.close();
  closeDatabase(database);
  rmSync(directory, { recursive: true, force: true });
});

async function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
) {
  const response = await app.inject({
    method,
    url,
    headers: {
      origin: "http://127.0.0.1:4318",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
  return {
    status: response.statusCode,
    json: () => response.json() as Record<string, unknown>,
  };
}

function queueRun(): number {
  const now = new Date().toISOString();
  const queued = database.sqlite
    .prepare(
      `insert into runs (
        node_id, platform, model, executor_profile_id, policy_version, role,
        attempt, status, retryability, retry_reason, retry_actions_json,
        exit_reason, error_json, created_at, updated_at, ended_at
      ) values (?, 'hermes', 'model-a', ?, 1, 'worker', 1, 'failed',
        'non_retriable', 'provider_failed',
        '[{"action":"stop","enabled":true,"disabled_reason":null}]',
        'provider_failed',
        '{"code":"provider_failed","message":"stopped","detail":null}', ?, ?, ?)
      returning id`,
    )
    .get(nodeId, profileId, now, now, now) as { id: number };
  return queued.id;
}

function register(runId: number) {
  return registerRunArtifacts({
    workspacePath: workspace,
    versionsRoot: join(directory, "artifact-versions"),
    boardId,
    nodeId,
    runId,
    workflow,
    now: new Date().toISOString(),
  });
}

describe("what a run produced", () => {
  it("registers the files a run left in its artifacts directory", async () => {
    const runId = queueRun();
    writeFileSync(join(workspace, "artifacts", "REVIEW.txt"), "findings");
    mkdirSync(join(workspace, "artifacts", "notes"));
    writeFileSync(join(workspace, "artifacts", "notes", "more.md"), "# more");

    await register(runId);

    const list = await request("GET", `/api/nodes/${nodeId}/artifacts`);
    expect(list.status).toBe(200);
    const artifacts = list.json().artifacts as {
      name: string;
      media_type: string;
      run_id: number;
    }[];
    // Named order, so the index does not reshuffle between retries.
    expect(artifacts.map((artifact) => artifact.name)).toEqual([
      "notes/more.md",
      "REVIEW.txt",
    ]);
    expect(artifacts[1]?.run_id).toBe(runId);
    expect(artifacts[0]?.media_type).toBe("text/markdown");
  });

  it("serves the text of an artifact so a reader need not open a path", async () => {
    const runId = queueRun();
    writeFileSync(
      join(workspace, "artifacts", "REVIEW.txt"),
      "the deliverable",
    );
    await register(runId);
    const list = await request("GET", `/api/nodes/${nodeId}/artifacts`);
    const artifact = (list.json().artifacts as { id: string }[])[0]!;

    const content = await request(
      "GET",
      `/api/artifacts/${artifact.id}/content`,
    );
    expect(content.status).toBe(200);
    expect(content.json().text).toBe("the deliverable");
    expect(content.json().truncated).toBe(false);
  });

  it("hands over the whole file, as an attachment, for work done off the card", async () => {
    const runId = queueRun();
    const body = `${"# Decision\n\n".repeat(400)}the end of a long record`;
    writeFileSync(
      join(workspace, "artifacts", "PROJ-559-review-decision.md"),
      body,
    );
    await register(runId);
    const list = await request("GET", `/api/nodes/${nodeId}/artifacts`);
    const artifact = (list.json().artifacts as { id: string }[])[0]!;

    // The content route is a preview bounded for a panel. A person taking the file
    // away to fix what it describes needs the bytes and the name they were given.
    const download = await app.inject({
      method: "GET",
      url: `/api/artifacts/${artifact.id}/download`,
    });

    expect(download.statusCode).toBe(200);
    expect(download.headers["content-disposition"]).toBe(
      'attachment; filename="PROJ-559-review-decision.md"',
    );
    expect(download.headers["content-type"]).toContain("text/markdown");
    expect(download.body).toBe(body);
  });

  it("hands over a whole run as one archive, named for the run", async () => {
    const runId = queueRun();
    writeFileSync(join(workspace, "artifacts", "REVIEW.md"), "the review");
    mkdirSync(join(workspace, "artifacts", "notes"));
    writeFileSync(
      join(workspace, "artifacts", "notes", "probe.txt"),
      "the probe",
    );
    await register(runId);

    // A run's files are read together — its report, its probes, its decision — so
    // leaving the card takes the set, not six visits to the Files tab.
    const archive = await app.inject({
      method: "GET",
      url: `/api/runs/${runId}/artifacts/download`,
    });

    expect(archive.statusCode).toBe(200);
    expect(archive.headers["content-type"]).toBe("application/zip");
    expect(archive.headers["content-disposition"]).toBe(
      `attachment; filename="run-${runId}-artifacts.zip"`,
    );
    const body = Buffer.from(archive.rawPayload);
    // Stored, not deflated: the bytes and the names are in the archive as written.
    expect(body.includes(Buffer.from(`run-${runId}/REVIEW.md`))).toBe(true);
    expect(body.includes(Buffer.from(`run-${runId}/notes/probe.txt`))).toBe(
      true,
    );
    expect(body.includes(Buffer.from("the review"))).toBe(true);
    expect(body.includes(Buffer.from("the probe"))).toBe(true);
  });

  it("answers 404 for a run the board does not know", async () => {
    const archive = await app.inject({
      method: "GET",
      url: "/api/runs/99999/artifacts/download",
    });

    expect(archive.statusCode).toBe(404);
  });

  it("updates a name a retry rewrote instead of colliding with it", async () => {
    const first = queueRun();
    writeFileSync(join(workspace, "artifacts", "REVIEW.txt"), "first");
    await register(first);

    const second = queueRun();
    writeFileSync(join(workspace, "artifacts", "REVIEW.txt"), "second draft");
    await register(second);

    const list = await request("GET", `/api/nodes/${nodeId}/artifacts`);
    const artifacts = list.json().artifacts as {
      id: string;
      run_id: number;
      size_bytes: number;
    }[];
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.run_id).toBe(second);
    expect(artifacts[0]?.size_bytes).toBe("second draft".length);
  });

  it("keeps the earlier copy readable when a later run rewrites the same file", async () => {
    // Exactly what production does: every run of a card writes into the SAME
    // workspace, so a version that pointed at the run's file would serve the newest
    // bytes under an older run's number. The copy is what makes it history.
    const workspace = join(directory, "workspace");
    mkdirSync(join(workspace, "artifacts"), { recursive: true });
    const file = join(workspace, "artifacts", "REVIEW.txt");
    const versionsRoot = join(directory, "artifact-versions");

    const first = queueRun();
    writeFileSync(file, "first draft");
    await registerRunArtifacts({
      workspacePath: workspace,
      versionsRoot,
      boardId,
      nodeId,
      runId: first,
      workflow,
      now: new Date().toISOString(),
    });

    const second = queueRun();
    writeFileSync(file, "second draft, longer than the first");
    await registerRunArtifacts({
      workspacePath: workspace,
      versionsRoot,
      boardId,
      nodeId,
      runId: second,
      workflow,
      now: new Date().toISOString(),
    });

    const output = await request("GET", `/api/nodes/${nodeId}/output`);
    const body = output.json() as {
      artifacts: {
        run_id: number;
        path: string;
        versions: { id: string; run_id: number; version: number }[];
      }[];
    };
    const artifact = body.artifacts[0]!;
    expect(artifact.run_id).toBe(second);
    // The copy's own path is what a request quotes so the next run reads the file
    // instead of a pasted copy of it.
    expect(artifact.path).toBe(file);
    expect(artifact.versions.map((version) => version.version)).toEqual([1, 2]);
    expect(artifact.versions.map((version) => version.run_id)).toEqual([
      first,
      second,
    ]);

    // The file on disk now holds run 2's text; v1 must still serve run 1's.
    expect(readFileSync(file, "utf8")).toBe(
      "second draft, longer than the first",
    );
    const older = await request(
      "GET",
      `/api/artifact-versions/${artifact.versions[0]!.id}/content`,
    );
    expect(older.status).toBe(200);
    expect(older.json().text).toBe("first draft");
    const newer = await request(
      "GET",
      `/api/artifact-versions/${artifact.versions[1]!.id}/content`,
    );
    expect(newer.json().text).toBe("second draft, longer than the first");
  });

  it("labels a run with the stage it ran in, not where the card sits now", async () => {
    const runId = queueRun();
    const now = new Date().toISOString();
    // The card was in Intake when this run started; a completion moved it to the
    // scratch board's only column. The verdict belongs to Intake.
    database.sqlite
      .prepare(
        `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values ('c_intake', ?, 'stage', 'Intake', '', 'triage', 9, ?, '{}', ?, ?)`,
      )
      .run(
        boardId,
        JSON.stringify({
          description: "Intake",
          guide_markdown: "Intake",
          color_token: null,
          icon: null,
          policy: { allowed_from: ["triage"], allowed_to: ["done"] },
          default_executor_profile_id: null,
          default_reviewer_profile_id: null,
          retry_policy: {},
          policy_version: 1,
        }),
        now,
        now,
      );
    const later = new Date(Date.parse(now) + 60_000).toISOString();
    database.sqlite
      .prepare(
        `insert into transitions (
          board_id, node_id, run_id, from_state, to_state, proposal_json,
          validation_json, actor_type, actor_id, created_at
        ) values (?, ?, ?, 'triage', 'done', '{}', '{}', 'engine', 'column_policy', ?)`,
      )
      .run(boardId, nodeId, runId, later);

    const output = await request("GET", `/api/nodes/${nodeId}/output`);
    expect(output.status, JSON.stringify(output.json())).toBe(200);
    const body = output.json() as {
      runs: { run: { id: number }; stage: { name: string | null } }[];
    };
    expect(body.runs[0]?.stage.name).toBe("Intake");
  });

  it("labels a run started after the card moved with the lane it moved to", async () => {
    const runId = queueRun();
    const now = new Date().toISOString();
    const earlier = new Date(Date.parse(now) - 60_000).toISOString();
    database.sqlite
      .prepare(
        `insert into transitions (
          board_id, node_id, run_id, from_state, to_state, proposal_json,
          validation_json, actor_type, actor_id, created_at
        ) values (?, ?, ?, 'done', 'done', '{}', '{}', 'engine', 'column_policy', ?)`,
      )
      .run(boardId, nodeId, runId, earlier);

    const output = await request("GET", `/api/nodes/${nodeId}/output`);
    const body = output.json() as {
      runs: { stage: { name: string | null } }[];
    };
    // The card had already moved when this run started, so the run belongs to the
    // lane it landed in; the scratch board's only column is Done.
    expect(body.runs[0]?.stage.name).toBe("Done");
  });

  it("states each run's verdict with the answer it ended on", async () => {
    const runId = queueRun();
    const now = new Date().toISOString();
    database.sqlite
      .prepare(
        "insert into events (board_id, node_id, run_id, type, payload_json, actor_type, actor_id, created_at) values (?, ?, ?, ?, ?, 'worker', 'hermes', ?)",
      )
      .run(
        boardId,
        nodeId,
        runId,
        "assistant.message.delta",
        JSON.stringify({
          text: "I have enough evidence to deliver the review.",
        }),
        now,
      );

    const output = await request("GET", `/api/nodes/${nodeId}/output`);
    expect(output.status, JSON.stringify(output.json())).toBe(200);
    const body = output.json() as {
      runs: { run: { id: number }; answer: { final_text: string | null } }[];
      stage: { name: string } | null;
      artifacts: unknown[];
    };
    expect(body.runs[0]?.run.id).toBe(runId);
    // A run that stopped short still hands over the text it answered with.
    expect(body.runs[0]?.answer.final_text).toBe(
      "I have enough evidence to deliver the review.",
    );
    expect(body.stage?.name).toBe("Done");
  });

  it("registers nothing when the run wrote nothing", async () => {
    await register(queueRun());
    const list = await request("GET", `/api/nodes/${nodeId}/artifacts`);
    expect(list.json().artifacts).toEqual([]);
  });
});
