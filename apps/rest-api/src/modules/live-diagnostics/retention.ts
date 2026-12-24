import { supabase } from "@repo/supabase";
import {
  deleteLiveDiagnostics,
  listExistingLiveDiagnosticsRefs,
  listExpiredLiveDiagnostics,
  type ExpiredLiveDiagnostics,
} from "@repo/supabase/queries/live/diagnostics";
import {
  listLiveDiagnosticsFiles,
  liveDiagnosticsPath,
  removeLiveDiagnosticsFiles,
  type StoredDiagnosticsFile,
} from "@repo/supabase/queries/live/diagnostics-files";
import { createIntervalJob } from "@/lib/interval-job";

/**
 * Removes the diagnostics of the Live app that we no longer keep, once an hour:
 *
 * - Bundles past expires_at (30 days): the files, then the row. A bundle whose
 *   files can't be removed keeps its row, so the next pass tries again.
 * - Files without a row: of a deleted account, or of an upload that failed
 *   halfway. Not in their first hour, because an upload stores its files
 *   before its row.
 */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 60 * 1000;
export const ORPHAN_GRACE_MS = 60 * 60 * 1000;
/** Of rows and of reference ids per request. */
const BATCH = 100;
/** The rest waits for the next pass. */
const MAX_BATCHES_PER_SWEEP = 50;

export interface RetentionResult {
  expired: number;
  orphans: number;
}

export interface RetentionDeps {
  listExpired: (now: Date, limit: number) => Promise<ExpiredLiveDiagnostics[]>;
  deleteRows: (ids: string[]) => Promise<void>;
  /** All of them, or fewer once the signal aborts. */
  listFiles: (signal: AbortSignal) => Promise<StoredDiagnosticsFile[]>;
  existingRefs: (refs: string[]) => Promise<string[]>;
  removeFiles: (paths: string[]) => Promise<void>;
  now?: () => number;
}

const refOf = (file: StoredDiagnosticsFile) => file.path.split("/")[1] ?? "";

export function createLiveDiagnosticsRetention(deps: RetentionDeps) {
  const now = deps.now ?? Date.now;

  async function removeExpired(signal: AbortSignal): Promise<number> {
    const before = new Date(now());
    let removed = 0;
    for (let i = 0; i < MAX_BATCHES_PER_SWEEP && !signal.aborted; i++) {
      const rows = await deps.listExpired(before, BATCH);
      if (rows.length === 0) break;
      await deps.removeFiles(rows.flatMap((row) => row.files.map((file) => liveDiagnosticsPath(row.user_id, row.ref, file.name))));
      await deps.deleteRows(rows.map((row) => row.id));
      removed += rows.length;
      if (rows.length < BATCH) break;
    }
    return removed;
  }

  async function removeOrphans(signal: AbortSignal): Promise<number> {
    const cutoff = now() - ORPHAN_GRACE_MS;
    // Storage may give no time (NaN). That isn't "old", so such a file waits.
    const old = (await deps.listFiles(signal)).filter((file) => file.createdAt < cutoff);
    const refs = [...new Set(old.map(refOf))];
    let removed = 0;
    for (let i = 0; i < refs.length && !signal.aborted; i += BATCH) {
      const batch = refs.slice(i, i + BATCH);
      const existing = new Set(await deps.existingRefs(batch));
      const gone = new Set(batch.filter((ref) => !existing.has(ref)));
      const orphans = old.filter((file) => gone.has(refOf(file)));
      if (orphans.length > 0) await deps.removeFiles(orphans.map((file) => file.path));
      removed += orphans.length;
    }
    return removed;
  }

  return createIntervalJob({
    name: "live-diagnostics-retention",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: async (signal): Promise<RetentionResult> => {
      let expired = 0;
      let orphans = 0;
      try {
        expired = await removeExpired(signal);
      } finally {
        // Also when the bundles failed.
        orphans = await removeOrphans(signal);
      }
      return { expired, orphans };
    },
    onDone: ({ expired, orphans }) => {
      if (expired || orphans) console.log(`[live-diagnostics-retention] removed ${expired} expired bundles and ${orphans} files without a row`);
    },
    errorContext: "live-diagnostics.retention",
  });
}

export const liveDiagnosticsRetention = createLiveDiagnosticsRetention({
  listExpired: (now, limit) => listExpiredLiveDiagnostics(supabase, now, limit),
  deleteRows: (ids) => deleteLiveDiagnostics(supabase, ids),
  listFiles: (signal) => listLiveDiagnosticsFiles(supabase, undefined, signal),
  existingRefs: (refs) => listExistingLiveDiagnosticsRefs(supabase, refs),
  removeFiles: (paths) => removeLiveDiagnosticsFiles(supabase, paths),
});
