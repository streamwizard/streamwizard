import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** What a link does for whoever joins through it. At least one of the two is there. */
export interface InviteExtras {
  code: string;
  roleId: string | null;
  /** Takes the place of the text in the join message. */
  welcomeText: string | null;
}

export interface SavedInviteExtras extends InviteExtras {
  /** What the streamer calls the link. */
  name: string | null;
  /** Nobody new can come in through it. Of a link for one person that is so as soon as they are in. */
  isGone: boolean;
}

/**
 * The links of a server that do something. A link of a temporary voice channel
 * never does, also not when it only turned out to be one after this was saved.
 */
export async function listInviteExtras(client: DBClient, guildId: string): Promise<SavedInviteExtras[]> {
  const { data, error } = await client
    .from("discord_invite_extras")
    .select("code, role_id, welcome_text, discord_invite_links!inner(name, source, gone_at)")
    .eq("guild_id", guildId)
    .neq("discord_invite_links.source", "voice");
  if (error) throw error;
  return data.map(({ code, role_id: roleId, welcome_text: welcomeText, discord_invite_links: { name, gone_at } }) => ({
    code,
    name,
    roleId,
    welcomeText,
    isGone: gone_at !== null,
  }));
}

/**
 * Saves what a link does. With neither of the two it does nothing any more.
 * One link too many for the plan throws (isDiscordLimitError).
 */
export async function saveInviteExtras(
  client: DBClient,
  guildId: string,
  { code, roleId, welcomeText }: InviteExtras,
): Promise<void> {
  if (roleId === null && welcomeText === null) {
    const { error } = await client.from("discord_invite_extras").delete().eq("guild_id", guildId).eq("code", code);
    if (error) throw error;
    return;
  }
  const extras = { role_id: roleId, welcome_text: welcomeText };
  // Not an upsert: that counts as one more, and is refused when the plan is full.
  const { data, error } = await client
    .from("discord_invite_extras")
    .update(extras)
    .eq("guild_id", guildId)
    .eq("code", code)
    .select("id");
  if (error) throw error;
  if (data.length > 0) return;
  const { error: failed } = await client.from("discord_invite_extras").insert({ guild_id: guildId, code, ...extras });
  if (failed) throw failed;
}
