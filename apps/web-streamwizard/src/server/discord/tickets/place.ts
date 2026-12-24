import "server-only";

import { DiscordApi, DiscordApiError, DiscordChannelType } from "@repo/discord-api";
import { combinePermissions, DiscordPermission } from "@repo/discord-api/permissions";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { ActionError } from "@/lib/action-error";
import { env } from "@/lib/env";
import { checkChannel } from "@/server/discord/servers/checked-ids";
import { forgetServerLists } from "@/server/workflows/discord-lists";

const VIEW = combinePermissions([DiscordPermission.ViewChannel]).toString();

/** Makes a category that only the bot sees. Each ticket's channel then lets in who it is for. */
async function makeCategory(guildId: string): Promise<string> {
  const discord = new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN });
  try {
    const { id } = await discord.guilds.createChannel({
      name: "Tickets",
      type: DiscordChannelType.GuildCategory,
      permission_overwrites: [
        // @everyone has the server's own id, and a bot the id of its app.
        { id: guildId, type: 0, deny: VIEW },
        { id: env.DISCORD_CLIENT_ID, type: 1, allow: VIEW },
      ],
      reason: "Tickets, set up in the StreamWizard dashboard",
    });
    // Or the page would say that the new one was deleted.
    forgetServerLists();
    return id;
  } catch (error) {
    if (!(error instanceof DiscordApiError)) throw error;
    if (error.kind === "not_allowed") {
      throw new ActionError("The bot may not make a category in your server. Give its role Manage Channels in Discord, or pick a category that is already there.");
    }
    if (error.kind === "refused") throw new ActionError("Discord didn't let the bot make a category. Pick one that is already there.");
    throw new ActionError("Discord didn't confirm the new category. Look in your server: if there is one named Tickets, pick it here. If not, try again in a minute.");
  }
}

/**
 * The Discord category the ticket channels go in: the picked one, checked when
 * it isn't what was saved, or a new one when they picked none.
 */
export async function placeForTickets(server: DiscordServer, picked: string | null, saved: string | null): Promise<string> {
  if (picked === null) return makeCategory(server.guild_id);
  if (picked !== saved) await checkChannel(server, picked, ["category"]);
  return picked;
}
