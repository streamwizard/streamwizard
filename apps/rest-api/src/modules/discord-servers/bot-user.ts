import { isSnowflake } from "@repo/schemas/ids";
import { env } from "@/env";

/** The bot's own user id, which a bot token starts with, in base64. Null when there is no token, or one that doesn't look like that. */
export function botUserId(token = env.DISCORD_BOT_TOKEN): string | null {
  const id = Buffer.from(token?.split(".")[0] ?? "", "base64").toString("latin1");
  return isSnowflake(id) ? id : null;
}
