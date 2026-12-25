import { combinePermissions, DiscordPermission, hasPermission, type DiscordPermissionBits } from "@repo/discord-api/permissions";
import type { DiscordProblemFeature } from "@repo/supabase/queries/discord/servers/problems";

type PermissionName = keyof typeof DiscordPermission;

interface BotPermission {
  /** The name Discord shows in its own settings, so people can find it there. */
  label: string;
  /** The features that don't work without it. The overview says so when it is missing. */
  neededFor: readonly DiscordProblemFeature[];
  /** The features that use it for one of their settings only. They report a problem themselves when they miss it. */
  usedFor?: readonly DiscordProblemFeature[];
}

/** Everything that posts something. */
const POSTS = ["alerts", "clips", "recap", "welcome", "messages", "tickets", "voice"] as const;

/**
 * Every permission the bot asks for when it is added to a server, and why. The
 * bot gets nothing that isn't on this list, so a permission without a feature
 * goes off it.
 */
export const BOT_PERMISSIONS = {
  ViewChannel: { label: "View Channels", neededFor: [...POSTS, "stats"] },
  SendMessages: { label: "Send Messages", neededFor: POSTS },
  EmbedLinks: { label: "Embed Links", neededFor: ["clips", "welcome", "messages", "tickets", "voice"], usedFor: ["alerts", "recap"] },
  AttachFiles: { label: "Attach Files", neededFor: ["tickets"], usedFor: ["welcome", "messages"] },
  ReadMessageHistory: { label: "Read Message History", neededFor: ["tickets"], usedFor: ["alerts", "clips", "recap", "voice", "commands"] },
  SendMessagesInThreads: { label: "Send Messages in Threads", neededFor: [], usedFor: ["alerts", "clips", "recap", "messages", "commands"] },
  CreatePublicThreads: { label: "Create Public Threads", neededFor: [], usedFor: ["messages", "commands"] },
  // Only for deleting a thread or forum post a workflow made, and for a forum tag that only moderators can use.
  ManageThreads: { label: "Manage Threads", neededFor: [], usedFor: ["commands"] },
  // Only for a ping of @everyone or @here, or of a role that members can't mention themselves.
  MentionEveryone: { label: "Mention @everyone, @here, and All Roles", neededFor: [], usedFor: ["alerts", "clips", "recap", "messages", "tickets"] },
  ManageMessages: { label: "Manage Messages", neededFor: [], usedFor: ["tickets", "commands"] },
  PinMessages: { label: "Pin Messages", neededFor: [], usedFor: ["tickets", "voice"] },
  ManageRoles: { label: "Manage Roles", neededFor: ["live_role", "twitch_roles", "join_role", "tickets", "voice"], usedFor: ["messages", "commands"] },
  // The invite tracker hears about new and deleted links only in channels it may manage.
  ManageChannels: { label: "Manage Channels", neededFor: ["stats", "tickets", "voice"], usedFor: ["invites"] },
  Connect: { label: "Connect", neededFor: ["stats", "voice"] },
  MoveMembers: { label: "Move Members", neededFor: ["voice"] },
  CreateInstantInvite: { label: "Create Invite", neededFor: [], usedFor: ["voice", "invites"] },
  CreateEvents: { label: "Create Events", neededFor: ["schedule"] },
} as const satisfies Partial<Record<PermissionName, BotPermission>>;

/**
 * Not asked for when the bot is added, because it is a lot to give for one
 * feature. Asked for once a server uses that feature.
 */
export const EXTRA_PERMISSIONS = {
  ManageGuild: { label: "Manage Server", neededFor: ["invites"] },
} as const satisfies Partial<Record<PermissionName, BotPermission>>;

const entries = (list: Partial<Record<PermissionName, BotPermission>>) =>
  Object.entries(list).map(([name, permission]) => ({ ...permission, bit: DiscordPermission[name as PermissionName] }));

const ASKED_FOR = entries(BOT_PERMISSIONS);
const EXTRA = entries(EXTRA_PERMISSIONS);

/**
 * The permissions to ask Discord for, as it wants them in the address. Adding
 * the bot again replaces what it had, so this is always the whole list, with
 * the extra ones for the features this server uses.
 */
export function permissionsToAsk(features: readonly DiscordProblemFeature[] = []): string {
  const extra = EXTRA.filter(({ neededFor }) => neededFor.some((feature) => features.includes(feature)));
  return combinePermissions([...ASKED_FOR, ...extra].map(({ bit }) => bit)).toString();
}

/** What the bot can't do in this server that the feature needs, by the names Discord shows. */
export function missingPermissions(feature: DiscordProblemFeature, botPermissions: DiscordPermissionBits): string[] {
  return [...ASKED_FOR, ...EXTRA]
    .filter(({ neededFor, bit }) => neededFor.includes(feature) && !hasPermission(botPermissions, bit))
    .map(({ label }) => label);
}
