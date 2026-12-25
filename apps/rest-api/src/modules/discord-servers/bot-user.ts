import { botUserIdIn } from "@repo/discord-api/bot-user";
import { env } from "@/env";

/** The bot's own user id. Null when there is no token to read it from. */
export const botUserId = (): string | null => botUserIdIn(env.DISCORD_BOT_TOKEN);
