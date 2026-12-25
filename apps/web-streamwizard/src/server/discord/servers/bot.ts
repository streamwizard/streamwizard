import "server-only";

import { createServerLeaver } from "@repo/discord-api";
import { createDiscordBotClient } from "@repo/discord-bot-client";
import { serviceAuthHeader } from "@repo/service-token";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listOwnedDiscordServers } from "@repo/supabase/queries/accounts/discord-servers";
import { markRoleChanges } from "@repo/supabase/queries/discord/servers/role-marks";
import { getServer, markServerRemoved } from "@repo/supabase/queries/discord/servers/servers";
import { env } from "@/lib/env";

/** Asks the running bot to do something at once. Never throws: see the results it gives. */
export const discordBot = createDiscordBotClient({
  baseUrl: env.DISCORD_BOT_INTERNAL_URL,
  authorization: serviceAuthHeader,
});

/**
 * Takes back the roles the bot gave, as many as it can in 20 seconds, and makes
 * it leave, whoever has the server and whatever its state. Asked from Discord
 * itself, so it also works while the bot is down. Refuses StreamWizard's own
 * server, and a server the bot isn't in is done.
 */
export async function leaveDiscordServer(guildId: string): Promise<void> {
  const server = await getServer(supabaseAdmin, guildId);
  const owned = server ? await listOwnedDiscordServers(supabaseAdmin, server.user_id) : [];
  const givenRoles = owned.find((entry) => entry.guildId === guildId)?.givenRoles ?? [];
  const leave = createServerLeaver({
    ownGuildId: env.DISCORD_GUILD_ID,
    botToken: env.DISCORD_BOT_TOKEN,
    markRoles: (change) => markRoleChanges(supabaseAdmin, change),
  });
  await leave({ guildId, givenRoles });
  if (server) await markServerRemoved(supabaseAdmin, guildId);
}
