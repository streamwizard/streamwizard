"use server";

import { selectReadyAssets } from "@repo/supabase/queries/assets/assets";
import { isAssetKeyOf } from "@repo/storage/asset-key";
import type { z } from "zod";
import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { getAssetsStorage } from "@/lib/media/assets-storage";
import { track } from "@/lib/tracking/track";
import { downloadMediaSchema } from "@/schemas/assets";

/**
 * Links that save files of the signed-in account under the names they have in
 * the library. The public address of a file can't do that: a browser shows
 * an image from another site instead of saving it. They work for 5 minutes.
 */
export async function getMediaDownloads(
  input: z.input<typeof downloadMediaSchema>,
): Promise<{ data: string[] | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = downloadMediaSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: "Can't tell which files to download. Reload and try again." };

  try {
    const storage = getAssetsStorage();
    if (!storage) throw new ActionError("Media storage is not configured on this environment.");
    const { data, error } = await selectReadyAssets(ctx.supabase, ctx.user.id);
    if (error) throw error;

    const asked = new Set(parsed.data.assetIds);
    const files = (data ?? []).filter((file) => asked.has(file.id) && isAssetKeyOf(file.key, ctx.user.id, file.id));
    if (files.length === 0) return { data: null, error: "File not found." };
    const links = await Promise.all(files.map((file) => storage.presignDownload(file.key, file.file_name)));
    await track("media_downloaded", { files: files.length }, ctx.user);
    return { data: links, error: null };
  } catch (err) {
    return { data: null, error: toActionError(err, "actions/media-downloads", "Couldn't start the download. Try again?") };
  }
}
