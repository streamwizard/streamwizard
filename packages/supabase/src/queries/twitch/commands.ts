import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export async function getEnabledCommandsByChannel(client: DBClient, channelId: string) {
  const { data, error } = await client
    .from("commands")
    .select(`
      custom_commands(id, message, action, command),
      default_chat_commands(id, message, action, command)
    `)
    .eq("enabled", true)
    .eq("channel_id", channelId);
  if (error) throw error;
  return data ?? [];
}
