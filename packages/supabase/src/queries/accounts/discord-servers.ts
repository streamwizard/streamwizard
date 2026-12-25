import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";

/** A Discord server the account added our bot to. */
export interface OwnedDiscordServer {
  guildId: string;
  /** False: the bot left or was removed earlier, and only our data is left. */
  botIsIn: boolean;
  /** Roles the bot put on members and hasn't taken off yet. Not the ones a member already had. */
  givenRoles: { discordUserId: string; roleId: string }[];
}

/** What an account deletion has to undo in Discord. Read it before the data goes: nothing else knows these servers. */
export async function listOwnedDiscordServers(client: SupabaseClient<Database>, userId: string): Promise<OwnedDiscordServer[]> {
  const { data: servers, error } = await client.from("discord_servers").select("guild_id, removed_at").eq("user_id", userId);
  if (error) throw error;

  return Promise.all(
    servers.map(async ({ guild_id: guildId, removed_at: removedAt }) => {
      const botIsIn = removedAt === null;
      return { guildId, botIsIn, givenRoles: botIsIn ? await listGivenRoles(client, guildId) : [] };
    }),
  );
}

async function listGivenRoles(client: SupabaseClient<Database>, guildId: string): Promise<OwnedDiscordServer["givenRoles"]> {
  const grants = await fetchAllPages((from, to) =>
    client
      .from("discord_role_grants")
      .select("discord_user_id, role_id")
      .eq("guild_id", guildId)
      .eq("already_had", false)
      .neq("state", "done")
      .order("id")
      .range(from, to),
  );
  // Two grants can have given the same role to the same person.
  const roles = new Map<string, OwnedDiscordServer["givenRoles"][number]>();
  for (const { discord_user_id: discordUserId, role_id: roleId } of grants) {
    if (discordUserId) roles.set(`${discordUserId}:${roleId}`, { discordUserId, roleId });
  }
  return [...roles.values()];
}

/**
 * Takes a server off an account without its tickets and settings. For
 * StreamWizard's own: deleteServerData() is the one for a streamer's. False
 * when the server isn't in their name.
 */
export async function dropServerRow(client: SupabaseClient<Database>, userId: string, guildId: string): Promise<boolean> {
  const { data, error } = await client
    .from("discord_servers")
    .delete()
    .eq("guild_id", guildId)
    .eq("user_id", userId)
    .select("guild_id");
  if (error) throw error;
  return data.length > 0;
}

/** The folder with the files of every ticket in a server: ticketFilesPrefix() puts each ticket's own folder in it. */
export function serverTicketFilesPrefix(guildId: string): string {
  return `discord-tickets/${guildId}/`;
}
