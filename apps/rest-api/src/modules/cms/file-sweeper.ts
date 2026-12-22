import { reportError } from "@repo/sentry";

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
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<FileSweepResult> | null = null;
  let stopping = false;

  async function removeFiles(): Promise<FileSweepResult> {
    const result: FileSweepResult = { removed: 0, failed: 0 };
    for (const file of await deps.claim(olderThan, MAX_FILES_PER_SWEEP)) {
      if (stopping) break; // the rest is for the next run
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

  function sweep(): Promise<FileSweepResult> {
    inFlight ??= removeFiles().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function run(): Promise<void> {
    try {
      const { removed, failed } = await sweep();
      if (removed || failed) console.log(`[${name}] removed ${removed}, failed ${failed}`);
    } catch (error) {
      reportError(error, `${name}.sweep`);
    }
  }

  function start(): void {
    if (timer) return;
    stopping = false;
    firstTimer = setTimeout(() => void run(), firstSweepDelayMs);
    firstTimer.unref?.();
    timer = setInterval(() => void run(), SWEEP_INTERVAL_MS);
    timer.unref?.();
  }

  /** Stops the timers and waits for the file a run is working on. */
  async function stop(): Promise<void> {
    stopping = true;
    if (firstTimer) clearTimeout(firstTimer);
    if (timer) clearInterval(timer);
    firstTimer = null;
    timer = null;
    await inFlight?.catch(() => null); // run() reports it
  }

  return { sweep, start, stop };
}
