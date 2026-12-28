import "server-only";

import { selectReadyAssets, selectStorageUsage } from "@repo/supabase/queries/assets/assets";
import { listAssetFolders } from "@repo/supabase/queries/assets/folders";
import { getUserAssetQuotaMb } from "@repo/supabase/queries/subscriptions/subscriptions";
import { ActionError, toActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import type { AssetKind } from "@/lib/media/asset-mime";
import { assetUrl } from "@/lib/media/asset-url";
import { orNull } from "@/lib/or-null";
import type { MediaResult } from "@/types/media";

// Every account gets 100MB for now, paid plans included. A plan can still raise
// it via plans.limits->storage->asset_quota_mb.
const DEFAULT_QUOTA_MB = 100;

type Reader = Pick<AuthContext, "supabase" | "user">;

export async function getQuotaBytes({ supabase, user }: Reader): Promise<number> {
  const planQuotaMb = await getUserAssetQuotaMb(supabase, user.id);
  return (planQuotaMb ?? DEFAULT_QUOTA_MB) * 1024 * 1024;
}

/** Only for showing: an upload is checked against the quota in Postgres. No row yet means nothing is stored. */
async function getUsedBytes({ supabase, user }: Reader): Promise<number> {
  const { data: usage, error } = await selectStorageUsage(supabase, user.id);
  if (error) throw error;
  return usage?.used_bytes ?? 0;
}

export function requireAssetUrl(key: string): string {
  const url = assetUrl(key);
  if (!url) throw new ActionError("Media storage is not configured on this environment.");
  return url;
}

async function readFiles({ supabase, user }: Reader) {
  const { data, error } = await selectReadyAssets(supabase, user.id);
  if (error) throw error;
  return data ?? [];
}

/** The whole library of the signed-in account. */
export async function loadAssetListing(ctx: Reader): Promise<MediaResult> {
  try {
    const [files, folders, used_bytes, quota_bytes] = await Promise.all([
      readFiles(ctx),
      listAssetFolders(ctx.supabase, ctx.user.id),
      orNull(getUsedBytes(ctx), "assets.storage-usage", { userId: ctx.user.id }),
      getQuotaBytes(ctx),
    ]);
    return {
      data: {
        files: files.map(({ key, kind, ...file }) => ({ ...file, kind: kind as AssetKind, url: requireAssetUrl(key) })),
        folders,
        used_bytes,
        quota_bytes,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: toActionError(err, "actions/assets", "Failed to load your media.") };
  }
}
