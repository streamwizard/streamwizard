import { combinePermissions, DiscordPermission, hasPermission, type DiscordPermissionBits } from "./permissions";

/** What a role with one of these can do to a server or its members is too much to give out by itself. */
const POWERS = combinePermissions([
  DiscordPermission.KickMembers,
  DiscordPermission.BanMembers,
  DiscordPermission.Administrator,
  DiscordPermission.ManageChannels,
  DiscordPermission.ManageGuild,
  DiscordPermission.ManageRoles,
  DiscordPermission.ManageWebhooks,
  DiscordPermission.ManageGuildExpressions,
  DiscordPermission.ManageEvents,
  DiscordPermission.MentionEveryone,
  DiscordPermission.ViewAuditLog,
  DiscordPermission.ViewCreatorMonetizationAnalytics,
]);

/** The same, but part of a moderator's work: fine on a role that only the channel's moderators get. */
const MODERATOR_POWERS = combinePermissions([
  DiscordPermission.ManageMessages,
  DiscordPermission.ManageThreads,
  DiscordPermission.ModerateMembers,
  DiscordPermission.ManageNicknames,
  DiscordPermission.MoveMembers,
  DiscordPermission.MuteMembers,
  DiscordPermission.DeafenMembers,
]);

/**
 * A role from Discord's REST API fits as it is. From discord.js, pass
 * `permissions.bitfield`. Positions only compare with positions from the same
 * place: discord.js numbers roles itself.
 */
export interface RoleFacts {
  id: string;
  position: number;
  /** It belongs to a bot, to boosting or to another integration. */
  managed: boolean;
  permissions: DiscordPermissionBits;
}

/** What a member can do with roles, see roleManager. */
export interface RoleManager {
  isOwner: boolean;
  canManageRoles: boolean;
  /** Position of their highest role. */
  highestPosition: number;
}

export type RoleRefusal =
  /** The role no longer exists. */
  | "missing"
  | "everyone"
  /** Discord gives and takes it itself. */
  | "managed"
  /** It opens something in the bot: tickets, voice channels or commands. */
  | "reserved"
  /** It has a permission that is too much to give out. */
  | "powerful"
  /** Not known what the bot can do right now: try again later, it isn't a no. */
  | "bot_unknown"
  /** The bot misses Manage Roles. */
  | "bot_no_manage_roles"
  /** The role isn't below the bot's highest one. */
  | "bot_too_low"
  /** The person behind the choice misses Manage Roles. */
  | "actor_no_manage_roles"
  /** The role isn't below that person's highest one. */
  | "actor_too_low";

export interface RoleCheck {
  /** The role as it is in Discord now, or null when it no longer exists. */
  role: RoleFacts | null;
  guildId: string;
  /** Null when it couldn't be read. */
  bot: RoleManager | null;
  /** Roles that open something in the bot: ticket staff, voice staff, and the roles with command permissions. */
  reservedRoleIds: Iterable<string>;
  /** The role goes only to moderators of the Twitch channel. */
  forModerators?: boolean;
  /** When somebody picks the role: the member whose power counts. The bot gives nothing they couldn't give themselves. */
  actor?: RoleManager;
}

/**
 * Why the bot may not hand this role out, or null when it may. Ask when the
 * role is picked and again each time before it is given: a role can get more
 * permissions or move up in between.
 */
export function whyRoleNotAllowed({ role, guildId, bot, reservedRoleIds, forModerators = false, actor }: RoleCheck): RoleRefusal | null {
  if (!role) return "missing";
  if (role.id === guildId) return "everyone";
  if (role.managed) return "managed";
  if (new Set(reservedRoleIds).has(role.id)) return "reserved";
  const tooMuch = forModerators ? POWERS : POWERS | MODERATOR_POWERS;
  if ((BigInt(role.permissions) & tooMuch) !== BigInt(0)) return "powerful";

  if (!bot) return "bot_unknown";
  if (!bot.canManageRoles) return "bot_no_manage_roles";
  if (role.position >= bot.highestPosition) return "bot_too_low";

  if (!actor || actor.isOwner) return null;
  if (!actor.canManageRoles) return "actor_no_manage_roles";
  if (role.position >= actor.highestPosition) return "actor_too_low";
  return null;
}

/** What a member can do with roles, worked out from the server's role list. */
export function roleManager(
  member: { userId: string; roleIds: readonly string[] },
  guild: { id: string; owner_id: string },
  roles: readonly RoleFacts[],
): RoleManager {
  // Everybody has @everyone, but Discord leaves it out of a member's roles.
  const held = roles.filter((role) => role.id === guild.id || member.roleIds.includes(role.id));
  const isOwner = member.userId === guild.owner_id;
  return {
    isOwner,
    canManageRoles: isOwner || hasPermission(combinePermissions(held.map((role) => role.permissions)), DiscordPermission.ManageRoles),
    highestPosition: Math.max(0, ...held.map((role) => role.position)),
  };
}
