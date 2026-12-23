import { reportError } from "@repo/sentry";
import type { R2ObjectInfo, R2Storage } from "@repo/storage";
import { assetKeyEnvironment } from "@repo/storage/asset-key";
import { supabase } from "@repo/supabase";
import { assetKeyExists, deleteUserAsset, selectAllAssetKeys, selectStalePendingAssets } from "@repo/supabase/queries/assets/assets";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { r2 } from "@/lib/r2";

/**
 * Media library hygiene. Postgres can't reach R2, so this runs here:
 * - pending user_assets rows older than the reservation window are uploads
 *   that never got confirmed, or files deleted while their upload link still
 *   worked; drop the row and any object it left behind.
 * - objects under assets/ with no row are orphans: a deleted account (rows
 *   cascade with auth.users), or an R2 delete that failed after its row went.
 *
 * "No row" only means something for files of this environment, because other
 * environments may use the same bucket. So the sweep looks at files whose path
 * names this environment (@repo/storage/asset-key) and leaves the rest alone,
 * also the older files whose path names none.
 *
 * A list of rows can also be wrong as a whole: an empty answer, or a database
 * restored from a backup that is older than the newest files. When more than a
 * few percent of the files have no row, or there are no rows at all, the sweep
 * deletes no orphan and reports it, every time, until someone has looked. Below
 * that, an orphan goes a week after its upload at the earliest, so after going
 * back to a backup of less than a week old every file is still there.
 *
 * A row is always inserted before its upload URL is minted, but the list of
 * rows is read over several requests while users keep changing the table. Files
 * younger than UPLOAD_GRACE_MS therefore don't count, and every orphan is
 * checked against the live table right before its delete.
 */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 30 * 1000;

/** Same window web-streamwizard uses for quota reservations. */
export const PENDING_RESERVATION_MS = 60 * 60 * 1000;
/** Upload URLs live 5 minutes; 15 leaves room for slow uploads and clock skew. */
export const UPLOAD_GRACE_MS = 15 * 60 * 1000;
export const KEEP_ORPHANS_MS = 7 * 24 * 60 * 60 * 1000;
const ASSET_PREFIX = "assets/";
/** The share of the files that may have no row, and a number that is fine in a small library too. */
export const MAX_ORPHAN_SHARE = 0.05;
export const FEW_ORPHANS = 5;

export interface AssetReconcileResult {
  removedPending: number;
  removedOrphans: number;
}

export interface AssetReconcilerDeps {
  /** What this environment is called in its files' paths. */
  environment: string;
  selectStalePending: (cutoff: string) => Promise<{ id: string; user_id: string; key: string }[]>;
  deleteRow: (id: string, userId: string) => Promise<void>;
  selectAllKeys: () => Promise<string[]>;
  keyExists: (key: string) => Promise<boolean>;
  listObjects: (prefix: string) => Promise<R2ObjectInfo[]>;
  deleteObject: (key: string) => Promise<void>;
  now?: () => number;
}

export function createAssetReconciler(deps: AssetReconcilerDeps) {
  const now = deps.now ?? Date.now;

  const isOtherEnvironment = (key: string) => {
    const environment = assetKeyEnvironment(key);
    return environment !== null && environment !== deps.environment;
  };

  async function reconcile(signal: AbortSignal): Promise<AssetReconcileResult> {
    const startedAt = now();
    const cutoff = new Date(startedAt - PENDING_RESERVATION_MS).toISOString();

    const stale = await deps.selectStalePending(cutoff);
    let deleteFailed = false;
    let removedPending = 0;
    for (const row of stale) {
      if (signal.aborted) break;
      // The object may exist if the client uploaded but never confirmed.
      // The row goes either way; a failed delete leaves an orphan that a later
      // sweep removes. One report per sweep, not one per row.
      if (!isOtherEnvironment(row.key)) {
        await deps.deleteObject(row.key).catch((err) => {
          if (!deleteFailed) reportError(err, "asset-reconciler: delete pending object", { assetId: row.id });
          deleteFailed = true;
        });
      }
      await deps.deleteRow(row.id, row.user_id);
      removedPending += 1;
    }

    const known = new Set(await deps.selectAllKeys());
    const files = (await deps.listObjects(ASSET_PREFIX)).filter((file) => assetKeyEnvironment(file.key) === deps.environment);
    const age = (file: R2ObjectInfo) => (file.lastModified ? startedAt - file.lastModified.getTime() : 0);
    const orphans = files.filter((file) => !known.has(file.key) && age(file) >= UPLOAD_GRACE_MS);

    const allowed = known.size === 0 ? 0 : Math.max(FEW_ORPHANS, files.length * MAX_ORPHAN_SHARE);
    if (orphans.length > allowed) {
      reportError(
        new Error("Too many media files have no row in the database, so none were deleted"),
        "asset-reconciler.too-many-orphans",
        { orphans: orphans.length, files: files.length, rows: known.size },
      );
      return { removedPending, removedOrphans: 0 };
    }

    let removedOrphans = 0;
    for (const orphan of orphans) {
      if (signal.aborted) break;
      if (age(orphan) < KEEP_ORPHANS_MS) continue;
      if (await deps.keyExists(orphan.key)) continue;
      await deps.deleteObject(orphan.key);
      removedOrphans += 1;
    }

    return { removedPending, removedOrphans };
  }

  const job = createIntervalJob({
    name: "asset-reconciler",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: reconcile,
    onDone: (r) => {
      if (r.removedPending || r.removedOrphans) {
        console.log(`[asset-reconciler] removed ${r.removedPending} stale pending, ${r.removedOrphans} orphans`);
      }
    },
    errorContext: "asset-reconciler: sweep",
  });

  return { ...job, sweep: job.run };
}

function createLiveAssetReconciler(storage: R2Storage) {
  return createAssetReconciler({
    environment: env.APP_ENV || env.NODE_ENV,
    selectStalePending: async (cutoff) => {
      const { data, error } = await selectStalePendingAssets(supabase, cutoff);
      if (error) throw error;
      return data ?? [];
    },
    deleteRow: async (id, userId) => {
      const { error } = await deleteUserAsset(supabase, id, userId);
      if (error) throw error;
    },
    selectAllKeys: () => selectAllAssetKeys(supabase),
    keyExists: (key) => assetKeyExists(supabase, key),
    listObjects: (prefix) => storage.listPrefix(prefix),
    deleteObject: (key) => storage.deleteObject(key),
  });
}

/** Null (off) unless the R2 env vars are set. */
export const assetReconciler = r2 ? createLiveAssetReconciler(r2) : null;
