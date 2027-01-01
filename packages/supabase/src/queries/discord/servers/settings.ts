import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";
import { restartAlertTargets } from "./alerts";
import { restartClipRules } from "./clips";
import { clearProblems } from "./problems";
import { endRoleGrants, type RoleGrantSource } from "./role-grants";

type DBClient = SupabaseClient<Database>;

export type DiscordServerSettings = Database["public"]["Tables"]["discord_server_settings"]["Row"];

/** The features with a switch in the settings. */
export const DISCORD_SERVER_SWITCHES = [
  "alerts",
  "clips",
  "recap",
  "live_role",
  "schedule",
  "twitch_roles",
  "welcome",
  "join_role",
  "leave",
  "boost",
  "stats",
  "voice",
  "invites",
  "analytics",
  "analytics_members",
  "analytics_leaderboard",
  "birthdays",
] as const;
export type DiscordServerSwitch = (typeof DISCORD_SERVER_SWITCHES)[number];
/** Tickets have their switch in the ticket settings. */
export type DiscordServerFeature = DiscordServerSwitch | "tickets";

export const switchColumn = <Switch extends DiscordServerSwitch>(name: Switch) => `${name}_enabled` as const;

/** Null for a server that isn't a streamer's. */
export async function getServerSettings(client: DBClient, guildId: string): Promise<DiscordServerSettings | null> {
  const { data, error } = await client.from("discord_server_settings").select("*").eq("guild_id", guildId).maybeSingle();
  if (error) throw error;
  return data;
}

export type ServerSettingsPatch = Partial<Omit<DiscordServerSettings, "guild_id" | "created_at" | "updated_at">>;

/** Roles we gave for a feature, by the reason they were given for. They come off when its switch goes off. */
const GRANTS_OF: Partial<Record<DiscordServerSwitch, RoleGrantSource>> = {
  live_role: "live",
  twitch_roles: "twitch",
  birthdays: "birthday",
};

/**
 * Saves settings, with what belongs to a switch: one that goes on posts from
 * now, not what it missed, and one that is off has no problems and no roles to
 * keep up. Roles for rewards stay until their time is up. Null when the server
 * is gone.
 */
export async function updateServerSettings(
  client: DBClient,
  guildId: string,
  patch: ServerSettingsPatch,
): Promise<DiscordServerSettings | null> {
  const current = await getServerSettings(client, guildId);
  if (!current) return null;

  // Before the switch: no job may see it on with an old starting point.
  const goesOn = (name: DiscordServerSwitch) => patch[switchColumn(name)] === true && !current[switchColumn(name)];
  if (goesOn("alerts")) await restartAlertTargets(client, guildId);
  if (goesOn("clips")) await restartClipRules(client, guildId);

  const { data, error } = await client
    .from("discord_server_settings")
    .update(patch)
    .eq("guild_id", guildId)
    .select()
    .maybeSingle();
  if (error) throw error;

  // For every switch that is saved as off, not only the ones that were on: if
  // this fails halfway, saving again finishes it.
  for (const name of DISCORD_SERVER_SWITCHES.filter((name) => patch[switchColumn(name)] === false)) {
    const source = GRANTS_OF[name];
    if (source) await endRoleGrants(client, { guildId, sources: [source] });
    await clearProblems(client, { guildId, feature: name });
  }
  return data;
}
