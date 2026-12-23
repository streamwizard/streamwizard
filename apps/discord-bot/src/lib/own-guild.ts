import { env } from "@/lib/env";

/**
 * Whether this is the StreamWizard server, the only one the bot answers in.
 * Without DISCORD_GUILD_ID the bot can't tell, and every server counts.
 */
export const isOwnGuild = (guildId: string): boolean => !env.DISCORD_GUILD_ID || guildId === env.DISCORD_GUILD_ID;
