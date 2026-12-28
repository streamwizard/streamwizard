import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/** Folders of the media library, and which one a file is shown in. A file's address never changes with it. */

type DBClient = SupabaseClient<Database>;

export type AssetFolder = Pick<Database["public"]["Tables"]["user_asset_folders"]["Row"], "id" | "name" | "parent_folder_id">;

const COLUMNS = "id, name, parent_folder_id";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";

/** What the database refused, for the caller to put in words. Anything else that goes wrong is thrown as it came. */
export class AssetFolderError extends Error {
  override name = "AssetFolderError";
  constructor(readonly reason: "name_taken" | "not_allowed" | "not_found") {
    super(reason);
  }
}

function asFolderError(error: { code?: string }): unknown {
  if (error.code === UNIQUE_VIOLATION) return new AssetFolderError("name_taken");
  // A folder below itself, too deep, or one too many.
  if (error.code === CHECK_VIOLATION) return new AssetFolderError("not_allowed");
  if (error.code === FOREIGN_KEY_VIOLATION) return new AssetFolderError("not_found");
  return error;
}

export async function listAssetFolders(client: DBClient, userId: string): Promise<AssetFolder[]> {
  const { data, error } = await client.from("user_asset_folders").select(COLUMNS).eq("user_id", userId).order("name");
  if (error) throw error;
  return data ?? [];
}

export async function createAssetFolder(
  client: DBClient,
  input: { userId: string; name: string; parentFolderId: string | null },
): Promise<AssetFolder> {
  const { data, error } = await client
    .from("user_asset_folders")
    .insert({ user_id: input.userId, name: input.name, parent_folder_id: input.parentFolderId })
    .select(COLUMNS)
    .single();
  if (error) throw asFolderError(error);
  return data;
}

/** Renames a folder, moves it, or both. False when the user has no such folder. */
export async function updateAssetFolder(
  client: DBClient,
  input: { id: string; userId: string; change: { name?: string; parent_folder_id?: string | null } },
): Promise<boolean> {
  const { data, error } = await client
    .from("user_asset_folders")
    .update(input.change)
    .eq("id", input.id)
    .eq("user_id", input.userId)
    .select("id");
  if (error) throw asFolderError(error);
  return (data ?? []).length > 0;
}

/**
 * The writes below need the service-role client, like the other writes to
 * user_assets, and are scoped by user_id.
 */

/** Deletes a folder and moves what is in it up one level. False when the user has no such folder. */
export async function deleteAssetFolder(client: DBClient, input: { id: string; userId: string }): Promise<boolean> {
  const { data, error } = await client.rpc("delete_user_asset_folder", { p_user_id: input.userId, p_folder_id: input.id });
  if (error) throw error;
  return data === true;
}

/** Puts files in a folder, or at the top level with null. The folder has to be the same user's. */
export async function moveAssetsToFolder(
  client: DBClient,
  input: { assetIds: string[]; userId: string; folderId: string | null },
): Promise<void> {
  const { error } = await client
    .from("user_assets")
    .update({ folder_id: input.folderId })
    .in("id", input.assetIds)
    .eq("user_id", input.userId);
  if (error) throw asFolderError(error);
}

/** Changes the name a file is shown under. False when the user has no such finished file. */
export async function renameAssetRow(client: DBClient, input: { id: string; userId: string; fileName: string }): Promise<boolean> {
  const { data, error } = await client
    .from("user_assets")
    .update({ file_name: input.fileName })
    .eq("id", input.id)
    .eq("user_id", input.userId)
    .eq("status", "ready")
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}
