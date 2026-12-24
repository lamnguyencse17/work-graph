import { symlinkSync } from "node:fs";

/**
 * Creates a directory link the way this platform allows it.
 *
 * On POSIX a directory symlink is unprivileged. On Windows `symlink` needs
 * Developer Mode or an elevated process, and CI runners have neither — but a
 * junction is an unprivileged reparse point that Node's `lstat` reports as a
 * symbolic link, which is what every containment check here reads. The link is
 * still a link: a crawl or a workspace guard that followed it would escape, and
 * the tests fail if one does.
 */
export function linkDirectory(target: string, path: string): void {
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
}

/** The same, for a file: Windows needs the privilege, so the test is given one. */
export function canCreateFileLink(): boolean {
  return process.platform !== "win32";
}
