/**
 * The bot's token (DISCORD_BOT_TOKEN), read when a call needs it, so an app
 * that only uses the types or the pure helpers doesn't have to set it. The app
 * checks it at boot in its own env schema.
 */
export function discordBotToken(): string {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) throw new Error("DISCORD_BOT_TOKEN is not set");
  return token;
}
