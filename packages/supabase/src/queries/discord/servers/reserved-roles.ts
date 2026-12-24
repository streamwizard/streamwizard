import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

/**
 * Roles that open something in the bot itself: ticket staff, voice staff and
 * the roles with command permissions. The bot never hands these out, so nobody
 * becomes staff by following a channel or pressing a button. Goes into
 * whyRoleNotAllowed() of @repo/discord-api/role-rules.
 */
export async function listReservedRoleIds(client: SupabaseClient<Database>, guildId: string): Promise<string[]> {
  const [tickets, categories, voice, hubs, commands] = await Promise.all([
    client.from("discord_ticket_settings").select("staff_role_id").eq("guild_id", guildId).maybeSingle(),
    client.from("discord_ticket_categories").select("staff_role_ids").eq("guild_id", guildId),
    client.from("discord_voice_settings").select("staff_role_ids").eq("guild_id", guildId).maybeSingle(),
    client.from("discord_voice_hubs").select("staff_role_ids").eq("guild_id", guildId),
    client.from("discord_command_permissions").select("role_id").eq("guild_id", guildId),
  ]);
  for (const { error } of [tickets, categories, voice, hubs, commands]) if (error) throw error;

  const roleIds = [
    tickets.data?.staff_role_id,
    ...(categories.data ?? []).flatMap((category) => category.staff_role_ids),
    ...(voice.data?.staff_role_ids ?? []),
    ...(hubs.data ?? []).flatMap((hub) => hub.staff_role_ids ?? []),
    ...(commands.data ?? []).map((permission) => permission.role_id),
  ];
  return [...new Set(roleIds.filter((id) => id != null))];
}
