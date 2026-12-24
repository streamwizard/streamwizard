import { env } from "@/lib/env";

/**
 * Whether this is StreamWizard's own server, for the log channel. Without
 * DISCORD_GUILD_ID every server counts. What the bot may do in a server is
 * decided in modules/servers/access.ts.
 */
export const isOwnGuild = (guildId: string): boolean => !env.DISCORD_GUILD_ID || guildId === env.DISCORD_GUILD_ID;
