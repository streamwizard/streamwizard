import {
  BadgeCheck,
  BellRing,
  CalendarDays,
  ChartNoAxesColumn,
  Clapperboard,
  Hand,
  Hash,
  Link2,
  type LucideIcon,
  Mic,
  Radio,
  Ticket,
  UserPlus,
} from "lucide-react";
import type { DiscordLimit } from "@repo/supabase/queries/discord/servers/limits";
import type { DiscordServerFeature, DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";

export interface DiscordFeature {
  /**
   * The switch in the server's settings (`<key>_enabled`), and the feature its
   * problems are filed under. Tickets have their switch on their own page.
   */
  key: DiscordServerFeature;
  icon: LucideIcon;
  label: string;
  /** What it does, in one line. */
  description: string;
  /** The page with its settings: a segment from DISCORD_TABS. Left out when the switch is all there is. */
  tab?: string;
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
 * The features a streamer can switch on, in the order of the overview. Only
 * what works from start to finish is here: a feature gets its line together
 * with its settings page.
 */
export const DISCORD_FEATURES: readonly DiscordFeature[] = [
  {
    key: "alerts",
    icon: BellRing,
    label: "Go-live alerts",
    description: "Posts in your server when you go live, or when a streamer you follow here does.",
    tab: "alerts",
    whenEmpty: "There's no alert yet. Pick a channel for one and save.",
  },
  {
    key: "clips",
    icon: Clapperboard,
    label: "New clips",
    description: "Posts new clips of your channel in Discord, where people can play them right away.",
    tab: "clips",
    limit: "max_clip_rules",
    whenEmpty: "The bot doesn't know where your clips go yet. Pick a channel and save.",
  },
  {
    key: "recap",
    icon: ChartNoAxesColumn,
    label: "Stream recap",
    description: "About 20 minutes after your stream, posts how long it was, your peak viewers, new followers, new subs and the top clips.",
    tab: "clips",
    missing: ({ recap_channel_id }) => (recap_channel_id ? null : "Pick the channel for it and save. That switches it on."),
  },
  {
    key: "twitch_roles",
    icon: BadgeCheck,
    label: "Twitch roles",
    description: "Gives your followers, subs, VIPs and mods a role, and takes it back when that ends.",
    tab: "roles",
    whenEmpty: "No role is picked yet. Pick one and save.",
  },
  {
    key: "live_role",
    icon: Radio,
    label: "Live role",
    description: "Gives you a role while you're live, so your server sees it.",
    tab: "roles",
    missing: ({ live_role_id }) => (live_role_id ? null : "Pick the role and save. Then you can switch it on."),
  },
  {
    key: "schedule",
    icon: CalendarDays,
    label: "Stream schedule",
    description: "Puts your Twitch schedule in your server's events. We look for changes every ten minutes.",
    tab: "schedule",
  },
  {
    key: "welcome",
    icon: Hand,
    label: "Welcome message",
    description: "Posts your message in a channel when somebody joins your server.",
    tab: "messages/welcome",
    missing: ({ welcome_channel_id, welcome_message }) =>
      welcome_channel_id && welcome_message ? null : "Pick the channel for it and save. Then you can switch it on.",
  },
  {
    key: "join_role",
    icon: UserPlus,
    label: "Role for new members",
    description: "Gives everybody who joins your server a role.",
    tab: "messages/welcome",
    missing: ({ join_role_id }) => (join_role_id ? null : "Pick the role and save. Then you can switch it on."),
  },
  {
    key: "tickets",
    icon: Ticket,
    label: "Tickets",
    description: "People press a button and get a private channel with your team.",
    tab: "tickets",
  },
  {
    key: "voice",
    icon: Mic,
    label: "Voice channels",
    description: "Gives whoever joins your lobby a voice channel of their own.",
    tab: "voice",
    limit: "max_voice_hubs",
    whenEmpty: "There's no lobby yet. Pick a voice channel for one and save.",
  },
  {
    key: "stats",
    icon: Hash,
    label: "Statistics channels",
    description: "Shows your members, your followers or that you're live in the name of a channel.",
    tab: "voice",
    limit: "max_stat_channels",
    whenEmpty: "No channel shows a number yet. Pick one and save.",
  },
  {
    key: "invites",
    icon: Link2,
    label: "Invite tracker",
    description: "Counts how many people join through each invite link, and how many of them stay.",
    tab: "invites",
  },
];

export const findFeature = (key: string): DiscordFeature | undefined => DISCORD_FEATURES.find((feature) => feature.key === key);
