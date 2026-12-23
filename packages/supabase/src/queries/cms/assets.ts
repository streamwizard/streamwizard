import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";

/**
 * CMS images (covers, inline images, OG images, avatars), uploaded by admins
 * in web-admin. Service-role client only: anon sees nothing here except the
 * avatars of live authors (see 20261014120000_cms_taxonomy_authors_assets.sql).
 */

type DBClient = SupabaseClient<Database>;
export type CmsAsset = Database["public"]["Tables"]["cms_assets"]["Row"];
export type CmsAssetUsageRow = Database["public"]["Functions"]["cms_asset_usage"]["Returns"][number];

const ASSET_COLUMNS =
  "id, key, original_name, mime_type, size_bytes, width, height, alt, is_decorative, focus_x, focus_y, status, created_at";

export interface InsertPendingCmsAssetInput {
  id: string;
  key: string;
  /** The file name as the admin picked it. */
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  alt: string;
  isDecorative: boolean;
  /** SHA-256 of the file as it was picked, when the browser could work it out. */
  fingerprint: string | null;
  createdBy: string;
}

export const insertPendingCmsAsset = withMetrics(
  "cms_assets",
  "insert",
  async (client: DBClient, input: InsertPendingCmsAssetInput) =>
    client.from("cms_assets").insert({
      id: input.id,
      key: input.key,
      original_name: input.originalName,
      mime_type: input.mimeType,
      size_bytes: input.sizeBytes,
      width: input.width,
      height: input.height,
      alt: input.alt,
      is_decorative: input.isDecorative,
      fingerprint: input.fingerprint,
      status: "pending",
      created_by: input.createdBy,
    }),
);

export const selectCmsAsset = withMetrics("cms_assets", "select", async (client: DBClient, id: string) =>
  client.from("cms_assets").select(ASSET_COLUMNS).eq("id", id).maybeSingle(),
);

/** The first ready image that was made from this file. Images from before the fingerprint have none. */
export const selectCmsAssetByFingerprint = withMetrics(
  "cms_assets",
  "select",
  async (client: DBClient, fingerprint: string) =>
    client
      .from("cms_assets")
      .select(ASSET_COLUMNS)
      .eq("fingerprint", fingerprint)
      .eq("status", "ready")
      .order("created_at")
      .order("id")
      .limit(1)
      .maybeSingle(),
);

/** The size R2 reports is the one we keep: it is what was actually stored. */
export const markCmsAssetReady = withMetrics(
  "cms_assets",
  "update",
  async (client: DBClient, id: string, sizeBytes: number) =>
    client
      .from("cms_assets")
      .update({ status: "ready", size_bytes: sizeBytes })
      .eq("id", id)
      .eq("status", "pending")
      .select(ASSET_COLUMNS)
      .maybeSingle(),
);

/**
 * Takes an upload out of use before its file is thrown away: from here on it
 * can't be confirmed or put in the place of another image. Null when that
 * already happened. deleteClaimedCmsUpload finishes it.
 */
export const claimCmsUpload = withMetrics("cms_assets", "update", async (client: DBClient, id: string) =>
  client.from("cms_assets").update({ status: "removing" }).eq("id", id).eq("status", "pending").select("id").maybeSingle(),
);

/**
 * Gives an image the file of a finished upload, in every post and version at
 * once. `data` has each live post with it: [{ footprint, refresh_id }]. Asking
 * again for the same upload changes nothing and gives the same answer.
 */
export const replaceCmsAsset = withMetrics(
  "cms_assets",
  "update",
  async (client: DBClient, id: string, uploadId: string) =>
    client.rpc("cms_replace_asset", { p_asset_id: id, p_upload_id: uploadId }),
);

/** Queues a refresh of `cacheTags` with it, and returns that row's id. Null when nothing changed. */
export const updateCmsAssetAlt = withMetrics(
  "cms_assets",
  "update",
  async (client: DBClient, id: string, alt: string, isDecorative: boolean, cacheTags: string[]) =>
    client.rpc("cms_set_asset_alt", { p_id: id, p_alt: alt, p_decorative: isDecorative, p_cache_tags: cacheTags }),
);

/**
 * Sets the part of an image that stays in view when it is cropped, in every
 * live post at once. `data` has the refreshes it queued: [{ before, after,
 * refresh_id }], the one of `cacheTags` without a post. Empty when nothing changed.
 */
export const updateCmsAssetFocus = withMetrics(
  "cms_assets",
  "update",
  async (client: DBClient, id: string, focus: { x: number; y: number }, cacheTags: string[]) =>
    client.rpc("cms_set_asset_focus", { p_id: id, p_x: focus.x, p_y: focus.y, p_cache_tags: cacheTags }),
);

export const deleteCmsAssetRow = withMetrics("cms_assets", "delete", async (client: DBClient, id: string) =>
  client.from("cms_assets").delete().eq("id", id),
);

/**
 * Uploads never confirmed within `olderThan`, claimed for cleanup: from here on
 * markCmsAssetReady can't confirm them. A claim that isn't finished with
 * deleteClaimedCmsUpload comes back on the next call.
 */
export const claimUnfinishedCmsUploads = withMetrics(
  "cms_assets",
  "update",
  async (client: DBClient, olderThan: string, limit: number) =>
    client.rpc("cms_claim_unfinished_uploads", { p_older_than: olderThan, p_limit: limit }),
);

export const deleteClaimedCmsUpload = withMetrics("cms_assets", "delete", async (client: DBClient, id: string) =>
  client.from("cms_assets").delete().eq("id", id).eq("status", "removing"),
);

/** Files that were replaced more than `olderThan` ago and that nothing uses. */
export const listReplacedCmsFiles = withMetrics(
  "cms_replaced_files",
  "select",
  async (client: DBClient, olderThan: string, limit: number) =>
    client.rpc("cms_replaced_files_to_delete", { p_older_than: olderThan, p_limit: limit }),
);

/** Forgets a replaced file, once it is deleted. `id` is the upload that replaced it. */
export const deleteReplacedCmsFile = withMetrics("cms_replaced_files", "delete", async (client: DBClient, id: string) =>
  client.from("cms_replaced_files").delete().eq("upload_id", id),
);

export interface CmsAssetListFilters {
  /** Every word has to be in the original file name or the alt text. */
  search?: string;
  /** Only the ones with neither alt text nor the decorative mark. */
  needsAlt?: boolean;
}

/** Ready images, newest first. */
export const listCmsAssets = withMetrics(
  "cms_assets",
  "select",
  async (client: DBClient, filters: CmsAssetListFilters, page: number, pageSize: number) => {
    let query = client
      .from("cms_assets")
      .select(ASSET_COLUMNS, { count: "exact" })
      .eq("status", "ready")
      .order("created_at", { ascending: false })
      // Images uploaded at the same moment keep one order on every page.
      .order("id")
      .range((page - 1) * pageSize, page * pageSize - 1);
    if (filters.needsAlt) query = query.eq("alt", "").eq("is_decorative", false);
    // Letters and digits only, so "obs settings" finds obs-settings.png and
    // nothing typed can change the filter.
    for (const word of filters.search?.normalize("NFC").match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
      query = query.or(`original_name.ilike.%${word}%,alt.ilike.%${word}%`);
    }
    return query;
  },
);

export const countCmsAssetsWithoutAlt = withMetrics("cms_assets", "select", async (client: DBClient) =>
  client
    .from("cms_assets")
    .select("id", { count: "exact", head: true })
    .eq("status", "ready")
    .eq("alt", "")
    .eq("is_decorative", false),
);

const listCmsAssetUsagePage = withMetrics(
  "cms_assets",
  "select",
  async (client: DBClient, ids: string[], from: number, to: number) =>
    client.rpc("cms_asset_usage", { p_asset_ids: ids }).order("asset_id").order("used_by").range(from, to),
);

/**
 * Where these images are used, a row per image and post or author. An image
 * without a row is safe to delete: the database checks the same list then.
 * Throws on a failed read.
 */
export function listCmsAssetUsage(client: DBClient, ids: string[]): Promise<CmsAssetUsageRow[]> {
  return fetchAllPages((from, to) => listCmsAssetUsagePage(client, ids, from, to));
}

/** Deletes an image that only saved versions use. The key of its file, or null when the image was gone already. */
export const deleteCmsAssetFromVersions = withMetrics("cms_assets", "delete", async (client: DBClient, id: string) =>
  client.rpc("cms_delete_asset_from_versions", { p_asset_id: id }),
);

/** Ready images by id, for resolving the images a draft points at (with its cover's alt text). */
export const selectCmsAssetsByIds = withMetrics("cms_assets", "select", async (client: DBClient, ids: string[]) =>
  client.from("cms_assets").select("id, key, mime_type, width, height, alt, is_decorative, focus_x, focus_y").in("id", ids).eq("status", "ready"),
);

/** The alt text of these images, for the check of a post's cover. */
export const listCmsAssetAlts = withMetrics("cms_assets", "select", async (client: DBClient, ids: string[]) =>
  client.from("cms_assets").select("id, alt, is_decorative").in("id", ids),
);
