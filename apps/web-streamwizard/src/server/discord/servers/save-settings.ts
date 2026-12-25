import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  DISCORD_SERVER_SWITCHES,
  type DiscordServerSettings,
  type ServerSettingsPatch,
  switchColumn,
  updateServerSettings,
} from "@repo/supabase/queries/discord/servers/settings";
import { ActionError } from "@/lib/action-error";
import { NOT_YOURS } from "./action";
import { discordBot } from "./bot";

export interface SavedSettings {
  settings: DiscordServerSettings;
  /** The bot heard about it. If not, it reads the settings again by itself within a minute. */
  botKnows: boolean;
}

/**
 * Saves settings of a server and tells the bot at once, with the switches that
 * just went on. A bot that can't be reached doesn't undo the save.
 */
export async function saveDiscordSettings(current: DiscordServerSettings, patch: ServerSettingsPatch): Promise<SavedSettings> {
  const settings = await updateServerSettings(supabaseAdmin, current.guild_id, patch);
  if (!settings) throw new ActionError(NOT_YOURS);

  const switchedOn = DISCORD_SERVER_SWITCHES.filter((name) => settings[switchColumn(name)] && !current[switchColumn(name)]);
  const { ok } = await discordBot.refreshServer(current.guild_id, switchedOn.length > 0 ? { switchedOn } : {});
  return { settings, botKnows: ok };
}
