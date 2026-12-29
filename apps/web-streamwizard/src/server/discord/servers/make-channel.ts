import "server-only";

import { DiscordApi, DiscordApiError, DiscordChannelType } from "@repo/discord-api";
import { combinePermissions, DiscordPermission } from "@repo/discord-api/permissions";
import { ActionError } from "@/lib/action-error";
import { env } from "@/lib/env";
import { forgetServerLists } from "@/server/workflows/discord-lists";

const bits = (...permissions: (keyof typeof DiscordPermission)[]) => combinePermissions(permissions.map((name) => DiscordPermission[name])).toString();
const VIEW = bits("ViewChannel");

/** The bot may not make channels in this server. */
export class MayNotMakeChannels extends ActionError {}

interface NewChannel {
  name: string;
  kind: "text" | "category";
  /** What people can't do in it, while the bot can. */
  closed: "to_read" | "to_write" | "to_nobody";
  /** Shows in the server's audit log. */
  reason: string;
}

/** Makes a channel or a category in a server, and gives its id. An ActionError says what went wrong. */
export async function makeChannel(guildId: string, { name, kind, closed, reason }: NewChannel): Promise<string> {
  const discord = new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN });
  const deny = closed === "to_read" ? VIEW : closed === "to_write" ? bits("SendMessages") : null;
  try {
    const { id } = await discord.guilds.createChannel({
      name,
      type: kind === "category" ? DiscordChannelType.GuildCategory : DiscordChannelType.GuildText,
      permission_overwrites: [
        // @everyone has the server's own id, and a bot the id of its app.
        ...(deny ? [{ id: guildId, type: 0 as const, deny }] : []),
        { id: env.DISCORD_CLIENT_ID, type: 1 as const, allow: kind === "category" ? VIEW : bits("ViewChannel", "SendMessages") },
      ],
      reason,
    });
    // Or the page would say that the new one was deleted.
    forgetServerLists();
    return id;
  } catch (error) {
    if (!(error instanceof DiscordApiError)) throw error;
    if (error.kind === "not_allowed") {
      throw new MayNotMakeChannels(
        `The bot may not make a ${kind === "category" ? "category" : "channel"} in your server. Give its role Manage Channels in Discord, or pick one that is already there.`,
      );
    }
    const what = kind === "category" ? "category" : "channel";
    if (error.kind === "refused") throw new ActionError(`Discord didn't let the bot make a ${what}. Pick one that is already there.`);
    throw new ActionError(`Discord didn't confirm the new ${what}. Look in your server: if there is one named ${name}, pick it here. If not, try again in a minute.`);
  }
}
