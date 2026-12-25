import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";

/** The roles the bot gives for something on Twitch, also while that is off. A button never gives one: having it has to mean something. */
export async function listTwitchRoleIds({ guild_id: guildId, live_role_id: liveRoleId }: DiscordServerSettings): Promise<string[]> {
  const rules = await listRoleRules(supabaseAdmin, guildId);
  return [...rules.map((rule) => rule.role_id), ...(liveRoleId ? [liveRoleId] : [])];
}
