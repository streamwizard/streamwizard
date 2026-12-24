import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

type DBClient = SupabaseClient<Database>;

// Role changes in streamers' servers are made by the bot, rest-api and the
// workflow engine. Discord then tells the bot about each one, and without a
// mark it would take our own change for one a person made and start their
// workflows on it. Marks are deleted after a day.

/** How long after a mark a role change still counts as ours. */
export const ROLE_MARK_MS = 5 * 60_000;

export interface MemberRoles {
  guildId: string;
  discordUserId: string;
  roleIds: string[];
}

/** Call it before the change. When it throws, don't change the role. Never for StreamWizard's own server. */
export async function markRoleChanges(
  client: DBClient,
  { guildId, discordUserId, roleIds }: MemberRoles,
  now = new Date(),
): Promise<void> {
  if (roleIds.length === 0) return;
  const { error } = await client.from("discord_role_marks").upsert(
    roleIds.map((roleId) => ({
      guild_id: guildId,
      discord_user_id: discordUserId,
      role_id: roleId,
      changed_at: now.toISOString(),
    })),
    { onConflict: "guild_id,discord_user_id,role_id" },
  );
  if (error) throw error;
}

/** Which of these roles we changed ourselves in the last 5 minutes. A failed read throws: then nobody knows, so start nothing. */
export async function findOwnRoleChanges(
  client: DBClient,
  { guildId, discordUserId, roleIds }: MemberRoles,
  now = new Date(),
): Promise<Set<string>> {
  if (roleIds.length === 0) return new Set();
  const { data, error } = await client
    .from("discord_role_marks")
    .select("role_id")
    .eq("guild_id", guildId)
    .eq("discord_user_id", discordUserId)
    .in("role_id", roleIds)
    .gt("changed_at", new Date(now.getTime() - ROLE_MARK_MS).toISOString());
  if (error) throw error;
  return new Set(data.map((mark) => mark.role_id));
}
