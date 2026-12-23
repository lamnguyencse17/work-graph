import { rmSync } from "node:fs";

/**
 * Removes a test's scratch directory.
 *
 * On POSIX an unlink is enough. Windows refuses to delete a file another handle
 * still has open — a SQLite connection that closed a moment ago, an indexer
 * reading a fresh file — so the removal is retried briefly rather than turning a
 * passed assertion into a teardown failure. `force` still lets a genuinely absent
 * tree pass.
 */
export function removeTree(path: string): void {
  rmSync(path, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 50,
  });
}
