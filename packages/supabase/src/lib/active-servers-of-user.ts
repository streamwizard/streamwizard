import type { SupabaseClient } from "@supabase/supabase-js";
import type { DiscordServerFeature } from "../queries/discord/servers/settings";
import type { Database } from "../types/supabase";

/** The ids of an account's Discord servers that may start things, or with a feature: that also have its switch on. */
export async function readActiveServerIdsOfUser(
  client: SupabaseClient<Database>,
  userId: string,
  feature?: DiscordServerFeature,
): Promise<string[]> {
  const { data, error } = await client
    .rpc("active_discord_servers", { p_feature: feature })
    .select("guild_id")
    .eq("user_id", userId)
    .order("guild_id");
  if (error) throw error;
  return data.map((server) => server.guild_id);
}
