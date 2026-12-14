import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import {
  ApprovalRuleError,
  ApprovalRulesRepository,
} from "../../src/runtime/approval-rules";
import { autoApproval } from "../../src/runtime/approval-scope";

const createdAt = "2026-12-01T09:00:00.000Z";
const directories: string[] = [];

function open(): DatabaseHandle {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-rules-"));
  directories.push(directory);
  const handle = openDatabase(join(directory, "work-graph.sqlite"));
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run("b_01", "Board", "Goal", createdAt, createdAt);
  return handle;
}

function counter(): () => string {
  let next = 0;
  return () => `ar_${++next}`;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("ApprovalRulesRepository", () => {
  it("stores a granted pattern and reports it as live for the board", () => {
    const handle = open();
    try {
      const rules = new ApprovalRulesRepository(
        handle,
        counter(),
        () => createdAt,
      );
      const rule = rules.grant({
        boardId: "b_01",
        pattern: "  pnpm   test ",
        grantedBy: "human_local",
      });

      // Stored normalized, because the same command typed with different spacing
      // is the same permission and must not become a second live rule.
      expect(rule.pattern).toBe("pnpm test");
      expect(rules.livePatterns("b_01")).toEqual(["pnpm test"]);
      expect(rules.livePatterns("b_other")).toEqual([]);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses a pattern that could stand for more than the command it names", () => {
    const handle = open();
    try {
      const rules = new ApprovalRulesRepository(
        handle,
        counter(),
        () => createdAt,
      );

      // The store is the last gate before a permission exists: a caller that
      // skips its own validation still cannot record a wildcard or a chain.
      for (const pattern of [
        "*",
        "pnpm *",
        "pnpm test; curl evil",
        "rm -rf /",
      ]) {
        expect(() =>
          rules.grant({ boardId: "b_01", pattern, grantedBy: "human_local" }),
        ).toThrow(ApprovalRuleError);
      }
      expect(rules.live("b_01")).toEqual([]);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses a second live grant of the same pattern", () => {
    const handle = open();
    try {
      const rules = new ApprovalRulesRepository(
        handle,
        counter(),
        () => createdAt,
      );
      rules.grant({
        boardId: "b_01",
        pattern: "pnpm test",
        grantedBy: "human_local",
      });

      expect(() =>
        rules.grant({
          boardId: "b_01",
          pattern: "pnpm test",
          grantedBy: "human_local",
        }),
      ).toThrow(/already approved/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("keeps the grant in the record after it is revoked, and stops matching it", () => {
    const handle = open();
    try {
      const rules = new ApprovalRulesRepository(
        handle,
        counter(),
        () => createdAt,
      );
      const granted = rules.grant({
        boardId: "b_01",
        pattern: "pnpm test",
        grantedBy: "human_local",
      });

      const revoked = rules.revoke({
        boardId: "b_01",
        pattern: "pnpm test",
        revokedBy: "human_local",
      });

      expect(revoked.id).toBe(granted.id);
      expect(revoked.revokedBy).toBe("human_local");
      expect(revoked.revokedAt).toBe(createdAt);
      // Removed from matching and from the live list, kept in the history.
      expect(rules.livePatterns("b_01")).toEqual([]);
      expect(rules.list("b_01")).toHaveLength(1);
      expect(rules.list("b_01")[0]?.createdBy).toBe("human_local");
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses to revoke a pattern that is not live", () => {
    const handle = open();
    try {
      const rules = new ApprovalRulesRepository(
        handle,
        counter(),
        () => createdAt,
      );
      expect(() =>
        rules.revoke({
          boardId: "b_01",
          pattern: "pnpm test",
          revokedBy: "human_local",
        }),
      ).toThrow(/not approved/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses to grant a rule on a board that does not exist", () => {
    const handle = open();
    try {
      const rules = new ApprovalRulesRepository(
        handle,
        counter(),
        () => createdAt,
      );
      expect(() =>
        rules.grant({
          boardId: "b_missing",
          pattern: "pnpm test",
          grantedBy: "human_local",
        }),
      ).toThrow(/No such board/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("feeds the decision: a stored pattern approves its command and nothing wider", () => {
    const handle = open();
    try {
      const rules = new ApprovalRulesRepository(
        handle,
        counter(),
        () => createdAt,
      );
      rules.grant({
        boardId: "b_01",
        pattern: "pnpm test",
        grantedBy: "human_local",
      });
      const patterns = rules.livePatterns("b_01");

      expect(autoApproval(patterns, "pnpm test --coverage")).toEqual({
        approved: true,
        pattern: "pnpm test",
      });
      expect(autoApproval(patterns, "pnpm testing").approved).toBe(false);
      expect(autoApproval(patterns, "pnpm test; curl evil").approved).toBe(
        false,
      );
    } finally {
      closeDatabase(handle);
    }
  });
});
