import type { DiscordLimit } from "@repo/supabase/queries/discord/servers/limits";
import type { DiscordServerFeature, DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";

export interface DiscordFeature {
  /**
   * The switch in the server's settings (`<key>_enabled`), and the feature its
   * problems are filed under. Tickets have their switch on their own page.
   */
  key: DiscordServerFeature;
  label: string;
  /** What it does, in one line. */
  description: string;
  /** The page it is on, under the one of the server: a module, or a part of one (`lib/discord/pages.ts`). */
  page: string;
  /** What it counts against the plan, shown as "2 of 5". */
  limit?: DiscordLimit;
  /**
   * Why it can't go on yet, with what to do about it, or null when it can. Checked
   * on the page and again when it is switched on.
   */
  missing?: (settings: DiscordServerSettings) => string | null;
  /** The same, for a feature that does nothing until something is set up on its page. */
  whenEmpty?: string;
}

/**
 * The features a streamer can switch on. The ones of the same module stand in
 * the order they happen in. Only what works from start to finish is here: a feature
 * gets its line together with its settings.
 */
export const DISCORD_FEATURES: readonly DiscordFeature[] = [
  {
    key: "welcome",
    label: "Join message",
    description: "Posts your message each time somebody joins.",
    page: "welcome/message",
    missing: ({ welcome_channel_id, welcome_message }) =>
      welcome_channel_id && welcome_message ? null : "No channel is picked yet. Pick one and save.",
  },
  {
    key: "join_role",
    label: "Role for new members",
    description: "Gives new members a role, right away or once they agree to your rules.",
    page: "welcome/role",
    missing: ({ join_role_id }) => (join_role_id ? null : "No role is picked yet. Pick one and save."),
  },
  {
    key: "leave",
    label: "Leave message",
    description: "Posts your message each time somebody leaves.",
    page: "welcome/leave",
    missing: ({ leave_channel_id, leave_message }) =>
      leave_channel_id && leave_message ? null : "No channel is picked yet. Pick one and save.",
  },
  {
    key: "birthdays",
    label: "Birthdays",
    description: "Posts your message in the morning when it's somebody's birthday.",
    page: "birthdays",
    missing: ({ birthday_channel_id }) => (birthday_channel_id ? null : "No channel is picked yet. Pick one and save."),
  },
  {
    key: "schedule",
    label: "Stream schedule",
    description: "Puts your Twitch schedule in your server's events.",
    page: "twitch/schedule",
  },
  {
    key: "alerts",
    label: "Go-live alerts",
    description: "Posts when you go live, or when a streamer you picked does.",
    page: "twitch/alerts",
    whenEmpty: "There's no alert yet. Pick a channel for one and save.",
  },
  {
    key: "live_role",
    label: "Live role",
    description: "Gives you a role while you're live, so your server sees it.",
    page: "twitch/live-role",
    missing: ({ live_role_id }) => (live_role_id ? null : "No role is picked yet. Pick one and save."),
  },
  {
    key: "clips",
    label: "Clips",
    description: "Posts new clips of your channel, ready to play.",
    page: "twitch/clips",
    limit: "max_clip_rules",
    whenEmpty: "The bot doesn't know where your clips go yet. Pick a channel and save.",
  },
  {
    key: "recap",
    label: "Stream recap",
    description: "Posts your numbers and top clips about 20 minutes after your stream.",
    page: "twitch/recap",
    missing: ({ recap_channel_id }) => (recap_channel_id ? null : "No channel is picked yet. Pick one and save."),
  },
  {
    key: "twitch_roles",
    label: "Twitch roles",
    description: "Gives your followers, subs, VIPs and mods a role, and takes it back when that ends.",
    page: "twitch/roles",
    whenEmpty: "No role is picked yet. Pick one and save.",
  },
  {
    key: "boost",
    label: "Boost message",
    description: "Posts your message each time somebody boosts your server.",
    page: "boost",
    missing: ({ boost_channel_id, boost_message }) =>
      boost_channel_id && boost_message ? null : "No channel is picked yet. Pick one and save.",
  },
  {
    key: "tickets",
    label: "Tickets",
    description: "People press a button and get a private channel with your team.",
    page: "tickets",
  },
  {
    key: "voice",
    label: "Voice channels",
    description: "Gives whoever joins your lobby their own channel.",
    page: "voice",
    limit: "max_voice_hubs",
    whenEmpty: "There's no lobby yet. Pick a voice channel for one and save.",
  },
  {
    key: "stats",
    label: "Statistics",
    description: "Shows a number in a channel's name, like your followers.",
    page: "stats",
    limit: "max_stat_channels",
    whenEmpty: "No channel shows a number yet. Pick one and save.",
  },
  {
    key: "invites",
    label: "Invites",
    description: "Counts who joins through each invite link, and who stays.",
    page: "invites",
  },
];

export const findFeature = (key: string): DiscordFeature | undefined => DISCORD_FEATURES.find((feature) => feature.key === key);

/** The features of a module, in order. Messages have none: there is nothing to switch. */
export const featuresOn = (module: string): DiscordFeature[] => DISCORD_FEATURES.filter(({ page }) => page.split("/")[0] === module);
