import { type BotResult, createDiscordBotClient } from "@repo/discord-bot-client";
import { serviceAuthHeader } from "@repo/service-token";
import { env } from "@/lib/env";
import { internalAuthHeader } from "@/lib/internal-auth-header";

// Server-only. Calls the Discord bot's internal Hono server. Settings are
// already in the DB when these run, so a failure never undoes a save — the
// bot's cache TTLs pick the change up — but actions (panel, test welcome)
// can't happen without it.

/** Calls about streamers' servers and their viewers. For our own server, see callBot. */
export const discordBot = createDiscordBotClient({
  baseUrl: env.DISCORD_BOT_INTERNAL_URL,
  // Only the routes of our own server still take the old shared secret (SW-494).
  authorization: (scope, claims) =>
    scope === "discord-guilds" ? internalAuthHeader(scope, env.DISCORD_BOT_INTERNAL_SECRET) : serviceAuthHeader(scope, claims),
});

/** Calls a staff route of our own server, by its path under /internal/guilds/:guildId. */
export const callBot = discordBot.callGuild;

/** Toast-ready warning for a failed cache refresh after a successful save. */
export function staleWarning(result: BotResult<unknown>): string | null {
  if (result.ok) return null;
  return `Saved, but the bot didn't confirm (${result.error}). The change applies within a few minutes.`;
}
