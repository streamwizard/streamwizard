"use server";

import {
  AssetFolderError,
  createAssetFolder,
  deleteAssetFolder,
  listAssetFolders,
  moveAssetsToFolder,
  updateAssetFolder,
} from "@repo/supabase/queries/assets/folders";
import { createAdminClient } from "@repo/supabase/next/admin";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { countActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext, type AuthContext } from "@/lib/auth";
import { loadAssetListing } from "@/lib/media/asset-listing";
import { missingFolder } from "@/lib/media/library";
import { track } from "@/lib/tracking/track";
import {
  createMediaFolderSchema,
  deleteMediaFolderSchema,
  ensureMediaFoldersSchema,
  moveMediaSchema,
  renameMediaFolderSchema,
} from "@/schemas/assets";
import type { MediaResult } from "@/types/media";

// Folders of the media library. Users write their own folder rows (RLS), and
// the database refuses a folder in someone else's or below itself. Which
// folder a file is in, and deleting a folder, go through the service role,
// scoped by user_id, like every other write to user_assets.

const TAG = "actions/media-folders";
const UNAUTHORIZED: MediaResult = { data: null, error: "Unauthorized" };
const GONE = "That folder is gone. Reload to see what's there.";

const REFUSED: Record<AssetFolderError["reason"], string> = {
  name_taken: "There's already a folder with that name here.",
  not_allowed: "That folder can't go there.",
  not_found: GONE,
};

function folderError(error: unknown, fallback: string): string {
  if (!(error instanceof AssetFolderError)) return toActionError(error, TAG, fallback);
  countActionError(error, TAG);
  return REFUSED[error.reason];
}

async function refreshed(ctx: AuthContext): Promise<MediaResult> {
  revalidatePath("/dashboard/media");
  return loadAssetListing(ctx);
}

export async function createMediaFolder(input: z.input<typeof createMediaFolderSchema>): Promise<MediaResult> {
  const ctx = await tryAuthContext();
  if (!ctx) return UNAUTHORIZED;
  const parsed = createMediaFolderSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: zodErrorMessage(parsed.error, "Can't use that name.") };
  const { name, parentId } = parsed.data;

  try {
    await createAssetFolder(ctx.supabase, { userId: ctx.user.id, name, parentFolderId: parentId });
    await track("media_folder_created", { is_subfolder: parentId !== null }, ctx.user);
    return await refreshed(ctx);
  } catch (error) {
    if (error instanceof AssetFolderError && error.reason === "not_allowed") {
      return { data: null, error: "No more folders fit here. Delete one, or make it less deep." };
    }
    return { data: null, error: folderError(error, "Couldn't make the folder. Try again?") };
  }
}

export async function renameMediaFolder(input: z.input<typeof renameMediaFolderSchema>): Promise<MediaResult> {
  const ctx = await tryAuthContext();
  if (!ctx) return UNAUTHORIZED;
  const parsed = renameMediaFolderSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: zodErrorMessage(parsed.error, "Can't use that name.") };
  const { folderId, name } = parsed.data;

  try {
    const found = await updateAssetFolder(ctx.supabase, { id: folderId, userId: ctx.user.id, change: { name } });
    return found ? await refreshed(ctx) : { data: null, error: GONE };
  } catch (error) {
    return { data: null, error: folderError(error, "Couldn't rename the folder. Try again?") };
  }
}

/** Its files and subfolders move up one level. Nothing in it is deleted. */
export async function deleteMediaFolder(input: z.input<typeof deleteMediaFolderSchema>): Promise<MediaResult> {
  const ctx = await tryAuthContext();
  if (!ctx) return UNAUTHORIZED;
  const parsed = deleteMediaFolderSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: GONE };

  try {
    const found = await deleteAssetFolder(createAdminClient(), { id: parsed.data.folderId, userId: ctx.user.id });
    if (found) await track("media_folder_deleted", {}, ctx.user);
    return await refreshed(ctx);
  } catch (error) {
    return { data: null, error: toActionError(error, TAG, "Couldn't delete the folder. Try again?") };
  }
}

/** Moves files and folders into a folder, or to the top level with a null target. */
export async function moveMedia(input: z.input<typeof moveMediaSchema>): Promise<MediaResult> {
  const ctx = await tryAuthContext();
  if (!ctx) return UNAUTHORIZED;
  const parsed = moveMediaSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: "Can't tell what to move. Reload and try again." };
  const { assetIds, folderIds, targetId } = parsed.data;
  const userId = ctx.user.id;

  try {
    if (assetIds.length > 0) await moveAssetsToFolder(createAdminClient(), { assetIds, userId, folderId: targetId });
    for (const id of folderIds) {
      await updateAssetFolder(ctx.supabase, { id, userId, change: { parent_folder_id: targetId } });
    }
    await track("media_moved", { files: assetIds.length, folders: folderIds.length }, ctx.user);
    return await refreshed(ctx);
  } catch (error) {
    // Part of it may have moved, so the answer has the library as it is now.
    const message = folderError(error, "Couldn't move that. Try again?");
    return { data: (await refreshed(ctx)).data, error: message };
  }
}

/**
 * Finds or makes the folders of a dropped folder. `folderIds` has the id of
 * the last folder of each path, in the order they came in.
 */
export async function ensureMediaFolders(
  input: z.input<typeof ensureMediaFoldersSchema>,
): Promise<{ data: { folderIds: string[] } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = ensureMediaFoldersSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: zodErrorMessage(parsed.error, "Can't read that folder.") };
  const { parentId, paths } = parsed.data;
  const userId = ctx.user.id;

  try {
    const folders = await listAssetFolders(ctx.supabase, userId);
    const folderIds: string[] = [];
    for (const path of paths) {
      for (;;) {
        const step = missingFolder(folders, parentId, path);
        if (step.done) {
          folderIds.push(step.folderId);
          break;
        }
        folders.push(await createAssetFolder(ctx.supabase, { userId, name: step.name, parentFolderId: step.parentId }));
      }
    }
    revalidatePath("/dashboard/media");
    return { data: { folderIds }, error: null };
  } catch (error) {
    if (error instanceof AssetFolderError && error.reason === "not_allowed") {
      return { data: null, error: "Your library has no room for that many folders." };
    }
    return { data: null, error: folderError(error, "Couldn't make the folders. Try again?") };
  }
}
