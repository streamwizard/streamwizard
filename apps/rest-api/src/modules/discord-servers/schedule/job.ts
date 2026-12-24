import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { syncSchedules } from "@/modules/discord-servers/schedule/sync-schedules";

/** Keeps the events in streamers' servers the same as their Twitch schedule. Null without the bot's token. */
export const discordSchedule = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-schedule",
      firstDelayMs: 90_000,
      intervalMs: 10 * 60_000,
      pass: syncSchedules,
      errorContext: "discord-servers.schedule-pass",
    })
  : null;
