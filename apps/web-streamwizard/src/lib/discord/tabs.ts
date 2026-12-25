export interface DiscordTab {
  /** The folder under /dashboard/discord/[guildId]. Empty for the overview. */
  segment: string;
  label: string;
}

/** The tabs of a server, in order. A page gets its line here once it exists. */
export const DISCORD_TABS: readonly DiscordTab[] = [
  { segment: "", label: "Overview" },
  { segment: "alerts", label: "Alerts" },
  { segment: "clips", label: "Clips and recap" },
  { segment: "roles", label: "Roles" },
  { segment: "schedule", label: "Schedule" },
  { segment: "messages", label: "Messages" },
  { segment: "tickets", label: "Tickets" },
  { segment: "voice", label: "Voice and statistics" },
  { segment: "invites", label: "Invites" },
];

export const DISCORD_HOME = "/dashboard/discord";

export const discordServerPath = (guildId: string, segment = ""): string =>
  `${DISCORD_HOME}/${guildId}${segment ? `/${segment}` : ""}`;
