import type { R2Storage } from "@repo/storage";
import { supabase } from "@repo/supabase";
import { claimUnfinishedCmsUploads, deleteClaimedCmsUpload } from "@repo/supabase/queries/cms/assets";
import { r2 } from "@/lib/r2";
import { createFileSweeper, type FileSweeperDeps } from "@/modules/cms/file-sweeper";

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
export const createUnfinishedUploadsSweeper = (deps: FileSweeperDeps) =>
  createFileSweeper({
    ...deps,
    name: "cms-unfinished-uploads",
    // The upload URL works for 5 minutes, so after a day nothing can still arrive.
    olderThan: "1 day",
    firstSweepDelayMs: 2 * 60 * 1000,
  });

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
