import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export async function getDefaultCommandsWithStatus(client: DBClient, channelId: string) {
  const { data: defaultCommands, error: defaultError } = await client
    .from("default_chat_commands")
    .select("*")
    .order("command", { ascending: true });

  if (defaultError) throw defaultError;

  const { data: channelCommands } = await client
    .from("commands")
    .select("default_command_id, enabled, id")
    .eq("channel_id", channelId);

  const enabledMap = new Map(
    channelCommands?.map((cmd) => [cmd.default_command_id, { enabled: cmd.enabled, commandId: cmd.id }]) ?? []
  );

  return defaultCommands.map((cmd) => ({
    ...cmd,
    enabled: enabledMap.get(cmd.id)?.enabled ?? false,
    channelCommandId: enabledMap.get(cmd.id)?.commandId,
  }));
}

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

/** One row per (channel, default command), enforced by a unique index, so the toggle is one upsert. */
export async function toggleDefaultCommand(client: DBClient, channelId: string, defaultCommandId: string, enabled: boolean) {
  const { error } = await client
    .from("commands")
    .upsert({ channel_id: channelId, default_command_id: defaultCommandId, enabled }, { onConflict: "channel_id,default_command_id" });
  if (error) throw error;
}
