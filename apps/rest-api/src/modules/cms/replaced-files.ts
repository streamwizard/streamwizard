import type { R2Storage } from "@repo/storage";
import { supabase } from "@repo/supabase";
import { deleteReplacedCmsFile, listReplacedCmsFiles } from "@repo/supabase/queries/cms/assets";
import { r2 } from "@/lib/r2";
import { createFileSweeper, type FileSweeperDeps } from "@/modules/cms/file-sweeper";

/**
 * The old files of blog and guide images that got another file in web-admin.
 * They stay for 30 days: cached pages, share cards and editors that are still
 * open ask for the old address for a while. The database keeps the list
 * (cms_replaced_files) and leaves out any file that is in use.
 */
export const createReplacedFilesSweeper = (deps: FileSweeperDeps) =>
  createFileSweeper({
    ...deps,
    name: "cms-replaced-files",
    // Web-admin's replace dialog says this too.
    olderThan: "30 days",
    firstSweepDelayMs: 4 * 60 * 1000,
  });

function createLiveSweeper(storage: R2Storage) {
  return createReplacedFilesSweeper({
    claim: async (olderThan, limit) => {
      const { data, error } = await listReplacedCmsFiles(supabase, olderThan, limit);
      if (error) throw error;
      return data ?? [];
    },
    deleteObject: (key) => storage.deleteObject(key),
    deleteRow: async (id) => {
      const { error } = await deleteReplacedCmsFile(supabase, id);
      if (error) throw error;
    },
  });
}

/** Null (off) unless the R2 env vars are set. */
export const replacedCmsFiles = r2 ? createLiveSweeper(r2) : null;
