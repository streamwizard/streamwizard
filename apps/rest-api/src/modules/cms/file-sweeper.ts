import { reportError } from "@repo/sentry";
import { createIntervalJob } from "@/lib/interval-job";

/**
 * Deletes image files the database has given up on, once an hour: first the
 * file, then the row that names it. A file that can't be deleted keeps its row,
 * so the next run tries again.
 */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
export const MAX_FILES_PER_SWEEP = 100;

export interface FileToDelete {
  id: string;
  key: string;
}

export interface FileSweepResult {
  removed: number;
  failed: number;
}

export interface FileSweeperDeps {
  /** Up to `limit` files that nobody can take into use any more. */
  claim: (olderThan: string, limit: number) => Promise<FileToDelete[]>;
  deleteObject: (key: string) => Promise<void>;
  deleteRow: (id: string) => Promise<void>;
}

interface FileSweeperOptions extends FileSweeperDeps {
  /** For the log and Sentry. */
  name: string;
  /** How long a file stays, as a Postgres interval. */
  olderThan: string;
  firstSweepDelayMs: number;
}

export function createFileSweeper({ name, olderThan, firstSweepDelayMs, ...deps }: FileSweeperOptions) {
  async function removeFiles(signal: AbortSignal): Promise<FileSweepResult> {
    const result: FileSweepResult = { removed: 0, failed: 0 };
    for (const file of await deps.claim(olderThan, MAX_FILES_PER_SWEEP)) {
      if (signal.aborted) break; // the rest is for the next run
      try {
        await deps.deleteObject(file.key);
        await deps.deleteRow(file.id);
        result.removed += 1;
      } catch (error) {
        // One report per run, not one per file: storage being down fails them all.
        if (result.failed === 0) reportError(error, `${name}.remove`, { id: file.id });
        result.failed += 1;
      }
    }
    return result;
  }

  const job = createIntervalJob({
    name,
    firstDelayMs: firstSweepDelayMs,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: removeFiles,
    onDone: ({ removed, failed }) => {
      if (removed || failed) console.log(`[${name}] removed ${removed}, failed ${failed}`);
    },
    errorContext: `${name}.sweep`,
  });

  return { ...job, sweep: job.run };
}
