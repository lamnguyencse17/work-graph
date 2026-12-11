import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { schema } from "./schema";

/**
 * Where the SQL migrations live, from the running module's own location.
 *
 * A compiled `dist/src/db/client.js` sits two directories under the package, so
 * `../../migrations` is right. A bundled single-file build sits directly in `dist/`,
 * where that path points outside the package — which is how a packaged engine failed
 * to boot with "Can't find meta/_journal.json" while every test passed. The folder is
 * therefore chosen by what exists, and `WORK_GRAPH_MIGRATIONS_DIR` wins outright for a
 * layout neither guess describes.
 */
function resolveMigrationsFolder(): string {
  const configured = process.env.WORK_GRAPH_MIGRATIONS_DIR;
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  const candidates = ["../../migrations", "../migrations", "./migrations"];
  for (const candidate of candidates) {
    const path = fileURLToPath(new URL(candidate, import.meta.url));
    if (existsSync(join(path, "meta", "_journal.json"))) return path;
  }
  // Nothing matched: return the package-relative default so the failure names the
  // path someone would expect rather than the last guess.
  return fileURLToPath(new URL(candidates[0]!, import.meta.url));
}

const MIGRATIONS_FOLDER = resolveMigrationsFolder();

export interface DatabaseHandle {
  readonly sqlite: Database.Database;
  readonly orm: BetterSQLite3Database<typeof schema>;
  transaction<T>(operation: () => T): T;
  close(): void;
}

export interface OpenDatabaseOptions {
  readonly migrate?: boolean;
  readonly busyTimeoutMs?: number;
}

export function migrateDatabase(sqlite: Database.Database): void {
  if (sqlite.inTransaction) {
    throw new Error("database migrations cannot run inside a transaction");
  }

  // Drizzle wraps every migration in a transaction. SQLite only honors
  // foreign_keys=OFF when it is set before BEGIN, so scope the pragma around the
  // runner and restore the caller's setting afterwards.
  const foreignKeys = sqlite.pragma("foreign_keys", { simple: true }) === 1;
  sqlite.pragma("foreign_keys = OFF");
  try {
    migrate(drizzle(sqlite, { schema }), {
      migrationsFolder: MIGRATIONS_FOLDER,
    });
  } finally {
    sqlite.pragma(`foreign_keys = ${foreignKeys ? 1 : 0}`);
  }
}

export function openDatabase(
  filename: string,
  options: OpenDatabaseOptions = {},
): DatabaseHandle {
  const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
  if (
    !Number.isInteger(busyTimeoutMs) ||
    busyTimeoutMs < 0 ||
    busyTimeoutMs > 2_147_483_647
  ) {
    throw new RangeError(
      "busyTimeoutMs must be a non-negative 32-bit integer.",
    );
  }

  const sqlite = new Database(filename);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma(`busy_timeout = ${busyTimeoutMs}`);

  if (options.migrate !== false) {
    migrateDatabase(sqlite);
  }

  const orm = drizzle(sqlite, { schema });
  let closed = false;

  return {
    sqlite,
    orm,
    transaction<T>(operation: () => T): T {
      return sqlite.transaction(operation)();
    },
    close(): void {
      if (!closed) {
        sqlite.close();
        closed = true;
      }
    },
  };
}

export function closeDatabase(handle: DatabaseHandle): void {
  handle.close();
}
