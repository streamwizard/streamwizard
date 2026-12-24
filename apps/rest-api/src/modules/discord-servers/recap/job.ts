import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { sendRecaps } from "@/modules/discord-servers/recap/send-recaps";

/** Sends the recap some time after a stream, in the servers of streamers. Null without the bot's token. */
export const discordRecaps = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-recaps",
      firstDelayMs: 30_000,
      intervalMs: 60_000,
      pass: sendRecaps,
      errorContext: "discord-servers.recap-pass",
    })
  : null;
