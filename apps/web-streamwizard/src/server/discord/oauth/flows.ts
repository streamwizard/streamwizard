/**
 * What we send people to Discord for. Each purpose has its own cookie and its
 * own address to come back to, so an answer for one can't be used for another.
 * The address has to be on the app's list of redirects at Discord, for every
 * environment, and needs a route.
 */
export const DISCORD_FLOWS = {
  /** A streamer adds the bot to a server. */
  install: {
    callbackPath: "/auth/callback/discord/install",
    scopes: ["bot", "applications.commands", "identify"],
  },
  /** A viewer connects their Twitch account. */
  link: {
    callbackPath: "/auth/callback/discord/viewer-link",
    scopes: ["identify", "connections"],
  },
  /** A viewer disconnects it again. */
  unlink: {
    callbackPath: "/auth/callback/discord/viewer-unlink",
    scopes: ["identify"],
  },
} as const satisfies Record<string, { callbackPath: string; scopes: readonly string[] }>;

export type DiscordPurpose = keyof typeof DISCORD_FLOWS;
