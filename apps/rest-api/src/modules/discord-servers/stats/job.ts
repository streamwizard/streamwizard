import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { updateStats } from "@/modules/discord-servers/stats/update-stats";

/** Keeps the numbers in the names of streamers' statistics channels right. Null without the bot's token. */
export const discordStats = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-stats",
      firstDelayMs: 2 * 60_000,
      intervalMs: 10 * 60_000,
      pass: updateStats,
      errorContext: "discord-servers.stats-pass",
    })
  : null;
