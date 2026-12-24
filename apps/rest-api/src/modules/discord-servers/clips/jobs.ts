import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { postClips, refreshWaitingClips } from "@/modules/discord-servers/clips/post-clips";

/** Posts new clips in the servers of streamers. Null without the bot's token. */
export const discordClips = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-clips",
      firstDelayMs: 30_000,
      intervalMs: 60_000,
      pass: postClips,
      errorContext: "discord-servers.clips-pass",
    })
  : null;

/** View counts for the rules with a minimum. A job of its own, so a long list doesn't hold up the posts. */
export const discordClipViews = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-clip-views",
      firstDelayMs: 60_000,
      intervalMs: 10 * 60_000,
      pass: refreshWaitingClips,
      errorContext: "discord-servers.clip-views-pass",
    })
  : null;
