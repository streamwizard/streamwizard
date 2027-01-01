import type { ComponentType } from "react";
import {
  Cake,
  ChartNoAxesColumn,
  DoorOpen,
  Link2,
  MessageSquareText,
  Mic,
  Rocket,
  Ticket,
  TriangleAlert,
} from "lucide-react";
import { FaTwitch } from "react-icons/fa";

export interface DiscordPart {
  /** The folder under the one of its module. */
  segment: string;
  label: string;
}

export interface DiscordModule {
  /** The folder under /dashboard/discord/[guildId]. */
  segment: string;
  /** In the sidebar and on the overview. */
  label: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /** What it is for, in one line. */
  description: string;
  /** Its parts, each on a page of its own: the menu under it in the sidebar. It has no page itself then. */
  parts?: readonly DiscordPart[];
}

/**
 * What a server has, as in the sidebar and on the overview. A module is one job
 * of the streamer, like welcoming somebody, with every feature that job needs: a
 * feature says itself which page it is on (`page` in features.ts).
 */
export const DISCORD_MODULES: readonly DiscordModule[] = [
  {
    segment: "welcome",
    label: "New member",
    icon: DoorOpen,
    description: "What happens when somebody joins or leaves your server.",
    parts: [
      { segment: "message", label: "Join message" },
      { segment: "rules", label: "Rules" },
      { segment: "role", label: "Role for new members" },
      { segment: "leave", label: "Leave message" },
    ],
  },
  {
    segment: "twitch",
    label: "Twitch",
    icon: FaTwitch,
    description: "What your server gets from your Twitch channel.",
    parts: [
      { segment: "schedule", label: "Stream schedule" },
      { segment: "alerts", label: "Go-live alerts" },
      { segment: "live-role", label: "Live role" },
      { segment: "clips", label: "Clips" },
      { segment: "recap", label: "Stream recap" },
      { segment: "roles", label: "Twitch roles" },
    ],
  },
  { segment: "boost", label: "Boost message", icon: Rocket, description: "Thanks whoever boosts your server." },
  { segment: "messages", label: "Messages", icon: MessageSquareText, description: "Your links or news, posted by the bot." },
  { segment: "birthdays", label: "Birthdays", icon: Cake, description: "Celebrates the birthdays of your members." },
  {
    segment: "tickets",
    label: "Tickets",
    icon: Ticket,
    description: "People press a button and get a private channel with your team.",
    parts: [
      { segment: "panels", label: "Panels" },
      { segment: "subjects", label: "Subjects" },
      { segment: "settings", label: "Settings" },
    ],
  },
  { segment: "voice", label: "Voice channels", icon: Mic, description: "Gives whoever joins your lobby their own channel." },
  { segment: "stats", label: "Statistics", icon: ChartNoAxesColumn, description: "Shows a number in a channel's name, like your followers." },
  { segment: "invites", label: "Invites", icon: Link2, description: "Counts who joins through each invite link, and who stays." },
];

/** Last in the sidebar, in red. No module: it has nothing to set up, so the overview has no card for it. */
export const DANGER_PAGE = { segment: "danger", label: "Danger zone", icon: TriangleAlert } as const;

export const DISCORD_HOME = "/dashboard/discord";

/** Where the rules are: a part of New member. */
export const RULES_PAGE = "welcome/rules";

export const discordServerPath = (guildId: string, segment = ""): string =>
  `${DISCORD_HOME}/${guildId}${segment ? `/${segment}` : ""}`;

/** A server in the sidebar. */
export interface SidebarServer {
  guildId: string;
  name: string;
  iconHash: string | null;
  /** Its settings can be changed: the bot is in it and may work there. */
  isActive: boolean;
}
