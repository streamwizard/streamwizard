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
const POSTS = ["alerts", "clips", "recap", "welcome", "leave", "boost", "birthdays", "messages", "tickets", "voice"] as const;

/**
 * Every permission the bot uses, and why. It asks for Administrator on top of
 * these, which holds all of them. They are asked for by name too: somebody can
 * untick Administrator at Discord, or have added the bot before we asked for it.
 */
export const BOT_PERMISSIONS = {
  ViewChannel: { label: "View Channels", neededFor: [...POSTS, "stats"] },
  SendMessages: { label: "Send Messages", neededFor: POSTS },
  EmbedLinks: { label: "Embed Links", neededFor: ["clips", "welcome", "leave", "boost", "birthdays", "messages", "tickets", "voice"], usedFor: ["alerts", "recap"] },
  AttachFiles: { label: "Attach Files", neededFor: ["tickets"], usedFor: ["welcome", "leave", "boost", "birthdays", "messages"] },
  ReadMessageHistory: { label: "Read Message History", neededFor: ["tickets"], usedFor: ["alerts", "clips", "recap", "voice", "commands"] },
  SendMessagesInThreads: { label: "Send Messages in Threads", neededFor: [], usedFor: ["alerts", "clips", "recap", "messages", "commands"] },
  CreatePublicThreads: { label: "Create Public Threads", neededFor: [], usedFor: ["messages", "commands"] },
  // Only for deleting a thread or forum post a workflow made, and for a forum tag that only moderators can use.
  // For the poll step of workflows, which says so itself when it misses it.
  SendPolls: { label: "Create Polls", neededFor: [] },
  ManageThreads: { label: "Manage Threads", neededFor: [], usedFor: ["commands"] },
  // Only for a ping of @everyone or @here, or of a role that members can't mention themselves.
  MentionEveryone: { label: "Mention @everyone, @here, and All Roles", neededFor: [], usedFor: ["alerts", "clips", "recap", "messages", "tickets"] },
  ManageMessages: { label: "Manage Messages", neededFor: [], usedFor: ["tickets", "commands"] },
  PinMessages: { label: "Pin Messages", neededFor: [], usedFor: ["tickets", "voice"] },
  ManageRoles: { label: "Manage Roles", neededFor: ["live_role", "twitch_roles", "join_role", "tickets", "voice"], usedFor: ["birthdays", "messages", "commands"] },
  // The invite tracker hears about new and deleted links only in channels it may manage. The others can make a channel to post in.
  ManageChannels: { label: "Manage Channels", neededFor: ["stats", "tickets", "voice"], usedFor: ["invites", "alerts", "clips", "recap", "welcome", "leave", "boost", "birthdays"] },
  Connect: { label: "Connect", neededFor: ["stats", "voice"] },
  MoveMembers: { label: "Move Members", neededFor: ["voice"] },
  CreateInstantInvite: { label: "Create Invite", neededFor: [], usedFor: ["voice", "invites"] },
  CreateEvents: { label: "Create Events", neededFor: ["schedule"] },
  ManageGuild: { label: "Manage Server", neededFor: ["invites"] },
} as const satisfies Partial<Record<PermissionName, BotPermission>>;

const entries = (list: Partial<Record<PermissionName, BotPermission>>) =>
  Object.entries(list).map(([name, permission]) => ({ ...permission, bit: DiscordPermission[name as PermissionName] }));

const USED = entries(BOT_PERMISSIONS);

/** The permissions to ask Discord for, as it wants them in the address. Adding the bot again replaces what it had, so this is always all of them. */
export const PERMISSIONS_TO_ASK = combinePermissions([DiscordPermission.Administrator, ...USED.map(({ bit }) => bit)]).toString();

/** Sees every channel, also the private ones, and never misses a permission. */
export const isAdministrator = (botPermissions: DiscordPermissionBits): boolean => hasPermission(botPermissions, DiscordPermission.Administrator);

/** What the bot can't do in this server that the feature needs, by the names Discord shows. */
export function missingPermissions(feature: DiscordProblemFeature, botPermissions: DiscordPermissionBits): string[] {
  return USED
    .filter(({ neededFor, bit }) => neededFor.includes(feature) && !hasPermission(botPermissions, bit))
    .map(({ label }) => label);
}
