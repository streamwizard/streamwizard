import { reportError } from "@repo/sentry";
import type { R2Storage } from "@repo/storage";
import { supabase } from "@repo/supabase";
import { claimUnfinishedCmsUploads, deleteClaimedCmsUpload } from "@repo/supabase/queries/cms/assets";
import { r2 } from "@/lib/r2";

/**
 * Blog and guide images whose upload was started in web-admin and never
 * confirmed: a closed tab, a failed upload. Once an hour, uploads that started
 * more than a day ago lose their file and their row.
 *
 * The order matters. The database claims the rows first (pending -> removing,
 * see cms_claim_unfinished_uploads), so an upload that is confirmed at the same
 * moment is either passed by or can't be confirmed any more. Then the file goes,
 * and the row last: when a file can't be deleted its row stays claimed and the
 * next run tries again.
 *
 * It only deletes files its own database has a claimed row for. It doesn't list
 * the bucket for files without a row: the key doesn't say which environment a
 * file belongs to, so one database can't tell that a file is nobody's.
 */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 2 * 60 * 1000;
/** The upload URL works for 5 minutes, so after a day nothing can still arrive. */
const UNFINISHED_AFTER = "1 day";
export const MAX_UPLOADS_PER_SWEEP = 100;

export interface UnfinishedUpload {
  id: string;
  key: string;
}

export interface UnfinishedUploadsResult {
  removed: number;
  failed: number;
}

export interface UnfinishedUploadsDeps {
  /** Claims up to `limit` uploads older than `olderThan`; nobody can confirm them after this. */
  claim: (olderThan: string, limit: number) => Promise<UnfinishedUpload[]>;
  deleteObject: (key: string) => Promise<void>;
  deleteRow: (id: string) => Promise<void>;
}

export function createUnfinishedUploadsSweeper(deps: UnfinishedUploadsDeps) {
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<UnfinishedUploadsResult> | null = null;
  let stopping = false;

  async function removeUnfinished(): Promise<UnfinishedUploadsResult> {
    const result: UnfinishedUploadsResult = { removed: 0, failed: 0 };
    for (const upload of await deps.claim(UNFINISHED_AFTER, MAX_UPLOADS_PER_SWEEP)) {
      if (stopping) break; // the rest stays claimed for the next run
      try {
        await deps.deleteObject(upload.key);
        await deps.deleteRow(upload.id);
        result.removed += 1;
      } catch (error) {
        // One report per run, not one per file: storage being down fails them all.
        if (result.failed === 0) reportError(error, "cms-unfinished-uploads.remove", { assetId: upload.id });
        result.failed += 1;
      }
    }
    return result;
  }

  function sweep(): Promise<UnfinishedUploadsResult> {
    inFlight ??= removeUnfinished().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function run(): Promise<void> {
    try {
      const { removed, failed } = await sweep();
      if (removed || failed) console.log(`[cms-unfinished-uploads] removed ${removed}, failed ${failed}`);
    } catch (error) {
      reportError(error, "cms-unfinished-uploads.sweep");
    }
  }

  function start(): void {
    if (timer) return;
    stopping = false;
    firstTimer = setTimeout(() => void run(), FIRST_SWEEP_DELAY_MS);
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

function createLiveSweeper(storage: R2Storage) {
  return createUnfinishedUploadsSweeper({
    claim: async (olderThan, limit) => {
      const { data, error } = await claimUnfinishedCmsUploads(supabase, olderThan, limit);
      if (error) throw error;
      return data ?? [];
    },
    deleteObject: (key) => storage.deleteObject(key),
    deleteRow: async (id) => {
      const { error } = await deleteClaimedCmsUpload(supabase, id);
      if (error) throw error;
    },
  });
}

/** Null (off) unless the R2 env vars are set. */
export const unfinishedCmsUploads = r2 ? createLiveSweeper(r2) : null;
