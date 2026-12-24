import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listAlertTargets } from "@repo/supabase/queries/discord/servers/alerts";
import { listClipRules } from "@repo/supabase/queries/discord/servers/clips";
import { listRoleRules } from "@repo/supabase/queries/discord/servers/role-rules";
import type { DiscordServerFeature, DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { listStatChannels } from "@repo/supabase/queries/discord/servers/stat-channels";
import { listVoiceHubs } from "@repo/supabase/queries/discord/voice";
import type { DiscordFeature } from "@/lib/discord/features";

/** What the features with a `whenEmpty` keep outside the settings of the server. */
async function isEmpty(key: DiscordServerFeature, guildId: string): Promise<boolean> {
  switch (key) {
    case "alerts":
      return (await listAlertTargets(supabaseAdmin, guildId)).length === 0;
    case "clips":
      return (await listClipRules(supabaseAdmin, guildId)).length === 0;
    case "twitch_roles":
      return (await listRoleRules(supabaseAdmin, guildId)).length === 0;
    case "voice":
      return (await listVoiceHubs(supabaseAdmin, guildId)).length === 0;
    case "stats":
      return (await listStatChannels(supabaseAdmin, guildId)).length === 0;
    default:
      throw new Error(`Nothing says where ${key} keeps what is set up`);
  }
}

/** Why a feature can't go on yet, with what to do about it, or null when it can. */
export async function whyNotOn({ key, missing, whenEmpty }: DiscordFeature, settings: DiscordServerSettings): Promise<string | null> {
  if (whenEmpty !== undefined && (await isEmpty(key, settings.guild_id))) return whenEmpty;
  return missing?.(settings) ?? null;
}
