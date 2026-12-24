/** Which way a viewer goes: connecting their Twitch account, or undoing it. The names are those of the two visits to Discord. */
export type ViewerPurpose = "link" | "unlink";

/**
 * The pages where a viewer connects their Twitch account to their Discord
 * account, and undoes it. The bot puts the first one in its messages, so that
 * address stays what it is.
 */
export const VIEWER_PAGES = {
  link: "/discord/link",
  choose: "/discord/link/choose",
  connected: "/discord/link/connected",
  unlink: "/discord/link/disconnect",
  confirm: "/discord/link/disconnect/confirm",
} as const;

/** Where a button goes to start the visit to Discord. Only for a plain link: the answer is Discord's own page. */
export const VIEWER_START = {
  link: "/auth/link/discord/viewer-link",
  unlink: "/auth/link/discord/viewer-unlink",
} as const satisfies Record<ViewerPurpose, string>;

/** Both ways can end like this. */
type SharedResult =
  /** They said no at Discord. */
  | "cancelled"
  /** Longer than ten minutes ago, used already, or started in another browser. */
  | "expired"
  /** Discord answered with something else than a yes. */
  | "refused"
  | "discord_down"
  | "busy"
  | "failed";

/** What the first page says after a visit that didn't end on a page of its own. Only this code is in the address. */
export interface ViewerResults {
  /** no_twitch: no Twitch account on their Discord profile that Discord confirmed. */
  link: SharedResult | "twitch_down" | "no_twitch";
  unlink: SharedResult | "disconnected" | "not_connected";
}

export const resultPath = <Purpose extends ViewerPurpose>(purpose: Purpose, result: ViewerResults[Purpose]): string =>
  `${VIEWER_PAGES[purpose]}?result=${result}`;
