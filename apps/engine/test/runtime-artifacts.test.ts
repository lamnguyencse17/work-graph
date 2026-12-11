import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ARTIFACT_PREVIEW_MAX_BYTES,
  readArtifactPreview,
} from "../src/runtime/artifacts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function file(size: number): string {
  const root = mkdtempSync(join(tmpdir(), "wg-preview-"));
  roots.push(root);
  const path = join(root, "REVIEW.txt");
  writeFileSync(path, "a".repeat(size));
  return path;
}

describe("a file's preview", () => {
  it("stops at the bound instead of holding the whole file", async () => {
    // A file that grew after registration is the case that would allocate
    // whatever it became; the read is bounded, not just the answer.
    const path = file(ARTIFACT_PREVIEW_MAX_BYTES * 4);

    const preview = await readArtifactPreview(path);

    expect(preview?.truncated).toBe(true);
    expect(preview?.text.length).toBe(ARTIFACT_PREVIEW_MAX_BYTES);
  });

  it("serves a small file whole and says it is not truncated", async () => {
    const preview = await readArtifactPreview(file(11));

    expect(preview?.truncated).toBe(false);
    expect(preview?.text).toBe("a".repeat(11));
  });
});
