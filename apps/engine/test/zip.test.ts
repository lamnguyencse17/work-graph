import { describe, expect, it } from "vitest";

import { buildZip } from "../src/runtime/zip";

/**
 * Read back what the writer claims. A zip is only useful if a normal unzip can open
 * it, and the parts that decide that are the end record, the central directory and
 * one local header per file — parsed here rather than trusted.
 */
function readZip(archive: Buffer) {
  const end = archive.length - 22;
  expect(archive.readUInt32LE(end)).toBe(0x06054b50);
  const count = archive.readUInt16LE(end + 10);
  let cursor = archive.readUInt32LE(end + 16);
  const entries: { name: string; bytes: Buffer }[] = [];

  for (let index = 0; index < count; index += 1) {
    expect(archive.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = archive.readUInt16LE(cursor + 10);
    const size = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString("utf8");

    expect(archive.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLength = archive.readUInt16LE(localOffset + 26);
    const localExtraLength = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;

    entries.push({
      name,
      bytes: archive.subarray(dataStart, dataStart + size),
    });
    expect(method).toBe(0);
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

describe("the archive a run hands over", () => {
  it("carries every file, under its own name and its own bytes", () => {
    const archive = buildZip([
      { name: "run-7/PROJ-559-cause.md", bytes: Buffer.from("# Cause\n") },
      { name: "run-7/notes/probe.txt", bytes: Buffer.from("probe") },
    ]);

    expect(readZip(archive)).toEqual([
      { name: "run-7/PROJ-559-cause.md", bytes: Buffer.from("# Cause\n") },
      { name: "run-7/notes/probe.txt", bytes: Buffer.from("probe") },
    ]);
  });

  it("keeps a name outside ASCII intact, because the header says it is UTF-8", () => {
    const archive = buildZip([
      { name: "run-7/ghi-chú.md", bytes: Buffer.from("xin chào") },
    ]);

    expect(readZip(archive)[0]?.name).toBe("run-7/ghi-chú.md");
  });

  it("writes an end record that points at the directory it just wrote", () => {
    const archive = buildZip([
      { name: "a.txt", bytes: Buffer.from("a") },
      { name: "b.txt", bytes: Buffer.from("bb") },
    ]);

    expect(archive.readUInt16LE(archive.length - 12)).toBe(2);
    expect(readZip(archive)).toHaveLength(2);
  });
});
