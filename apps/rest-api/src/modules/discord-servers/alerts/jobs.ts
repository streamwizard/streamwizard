import { TwitchApi } from "@repo/twitch-api";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { refreshAlertNames } from "@/modules/discord-servers/alerts/names";
import { createAlertPoll } from "@/modules/discord-servers/alerts/poller";
import { handleAlertPosts } from "@/modules/discord-servers/alerts/posts";

const MINUTE_MS = 60_000;

/** Who is live among the channels that servers follow. Null without the bot's token, like the two below. */
export const discordAlerts = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-alerts",
      firstDelayMs: 10_000,
      intervalMs: MINUTE_MS,
      pass: createAlertPoll({
        listStreams: (ids) => new TwitchApi().streams.getStreamsByIds(ids),
        getOwnStream: (broadcasterId) => new TwitchApi(broadcasterId).streams.getStream(),
      }),
      errorContext: "discord-servers.alert-poll",
    })
  : null;

/**
 * The posts that have to be sent again or ended. A job of its own, so Twitch
 * being slow doesn't hold them up, and more often: a live post is worth most in
 * the first minutes.
 */
export const discordAlertPosts = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-alert-posts",
      firstDelayMs: 20_000,
      intervalMs: 20_000,
      pass: handleAlertPosts,
      errorContext: "discord-servers.alert-posts",
    })
  : null;

/** The names and pictures in the alerts, once a day. */
export const discordAlertNames = env.DISCORD_BOT_TOKEN
  ? createIntervalJob({
      name: "discord-alert-names",
      firstDelayMs: 15 * MINUTE_MS,
      intervalMs: 24 * 60 * MINUTE_MS,
      pass: refreshAlertNames,
      onDone: (count) => console.log(`[discord-alert-names] refreshed ${count} channel(s)`),
      errorContext: "discord-servers.alert-names",
    })
  : null;
