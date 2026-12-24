import type { Guild } from "discord.js";
import { supabase } from "@repo/supabase";
import { updateServerDetails, type DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { dropServerAccess } from "../access";

/** Saves a server's name and icon when they aren't what we have. */
export async function saveServerDetails(guild: Guild, server: DiscordServer): Promise<void> {
  if (server.name === guild.name && server.icon_hash === guild.icon) return;
  await updateServerDetails(supabase, guild.id, { name: guild.name, iconHash: guild.icon });
  dropServerAccess(guild.id);
}
