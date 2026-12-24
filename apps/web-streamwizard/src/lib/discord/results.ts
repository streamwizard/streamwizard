/**
 * What the page says after somebody comes back from Discord, or after a server
 * is gone. Only the code is in the address (`?result=`), and a code that isn't
 * here shows nothing.
 */
export const DISCORD_RESULTS = {
  added: { good: true, text: "The bot is in your server. Set up what you want to use below." },
  updated: { good: true, text: "The bot is added again. A permission that's still missing shows below." },
  removed: { good: true, text: "The bot left your server. Your settings are kept for 30 days, in case you add it again." },
  deleted: { good: true, text: "Everything we saved about that server is deleted." },
  cancelled: { good: false, text: "You stopped at Discord, so nothing changed there." },
  expired: {
    good: false,
    text: "That took longer than ten minutes, or it was started in another browser or tab. Nothing changed, so start again from here.",
  },
  refused: { good: false, text: "Discord didn't confirm it, so we saved nothing. Start again from here." },
  unreachable: { good: false, text: "Discord didn't answer, so we saved nothing. Try again in a few minutes." },
  failed: { good: false, text: "Something went wrong on our side, so we saved nothing. Try again in a few minutes." },
  not_invited: { good: false, text: "The Discord bot is invite only for now, and this account has no invite." },
  limit: {
    good: false,
    text: "The bot is already in as many servers as your plan allows. Remove it from one of them first, then add this one.",
  },
  taken: {
    good: false,
    text: "Another StreamWizard account already runs the bot in that server. Ask whoever that is to remove it there first.",
  },
  blocked: { good: false, text: "We switched the bot off for that server. Think that's wrong? Open a ticket in our Discord." },
  own_server: { good: false, text: "That's StreamWizard's own server. Pick one of yours." },
} as const satisfies Record<string, { good: boolean; text: string }>;

export type DiscordResult = keyof typeof DISCORD_RESULTS;

export const discordResult = (code: string | undefined): { good: boolean; text: string } | null =>
  code !== undefined && Object.hasOwn(DISCORD_RESULTS, code) ? DISCORD_RESULTS[code as DiscordResult] : null;
