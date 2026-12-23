import { readFileSync } from "node:fs";

/** The commit in `file`, or "unknown" when it holds none. Exported for the test. */
export function readCommit(file: string): string {
  try {
    const commit = readFileSync(file, "utf8").trim();
    return /^[0-9a-f]{40}$/.test(commit) ? commit : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The commit this app was built from, for its health answer. Every app image
 * holds it in /commit (scripts/docker/source-commit.sh); "unknown" outside an
 * image, or when the build had no git data.
 */
export const commit = readCommit("/commit");
