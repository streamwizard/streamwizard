import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

/** Where the files of the media library are used. */

type UseRow = Database["public"]["Functions"]["user_asset_uses"]["Returns"][number];

/** One place, and which of the asked files it uses. The generated type doesn't know which columns can be null. */
export type AssetUseRow = Pick<UseRow, "kind" | "asset_ids"> & {
  [Column in "id" | "name" | "guild_id" | "server_name"]: UseRow[Column] | null;
};

/** Needs the service-role client: users can't read the Discord tables. Reads only what `userId` made. */
export async function listAssetUses(
  client: SupabaseClient<Database>,
  input: { userId: string; assetIds: string[] },
): Promise<AssetUseRow[]> {
  const { data, error } = await client.rpc("user_asset_uses", { p_user_id: input.userId, p_asset_ids: input.assetIds });
  if (error) throw error;
  return data ?? [];
}
