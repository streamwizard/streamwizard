// What Discord answers about a server, only the fields we read.

/** Channel type numbers. Any other one passes through as a number. */
export const DiscordChannelType = {
  GuildText: 0,
  GuildVoice: 2,
  GuildCategory: 4,
  GuildAnnouncement: 5,
  AnnouncementThread: 10,
  PublicThread: 11,
  PrivateThread: 12,
  GuildStageVoice: 13,
  GuildForum: 15,
  GuildMedia: 16,
} as const;

export interface DiscordGuild {
  id: string;
  name: string;
  icon: string | null;
  owner_id: string;
  system_channel_id: string | null;
  /** The server's own invite address (discord.gg/<this>), when it has one. */
  vanity_url_code: string | null;
  approximate_member_count?: number;
  approximate_presence_count?: number;
}

/** A tag that posts in a forum or media channel can have. */
export interface DiscordForumTag {
  id: string;
  /** Up to 20 characters. */
  name: string;
  /** Only who has Manage Threads may put it on a post. */
  moderated: boolean;
}

export interface DiscordChannel {
  id: string;
  /** The server it is in. Missing on a direct message. */
  guild_id?: string;
  name: string;
  type: number;
  parent_id: string | null;
  position: number;
  /** Discord's channel flags as one number (`forumNeedsTag`). */
  flags?: number;
  /** The tags of a forum or media channel, at most 20. */
  available_tags?: DiscordForumTag[];
  /** What roles and members may do here that differs from the server. */
  permission_overwrites?: DiscordPermissionOverwrite[];
}

/** What a role or a member may do in one channel. */
export interface DiscordPermissionOverwrite {
  /** The role's or the user's id. */
  id: string;
  /** 0 for a role, 1 for a member. */
  type: 0 | 1;
  /** Permission bits as a decimal string. */
  allow?: string;
  deny?: string;
}

export interface DiscordCreateChannelInput {
  /** 1 to 100 characters. Discord writes a text channel's name in lower case with dashes. */
  name: string;
  /** A DiscordChannelType. */
  type: number;
  topic?: string;
  /** The category it goes in. */
  parent_id?: string;
  position?: number;
  permission_overwrites?: DiscordPermissionOverwrite[];
  /** Shown in the server's audit log. */
  reason?: string;
}

export interface DiscordRole {
  id: string;
  name: string;
  color: number;
  position: number;
  managed: boolean;
  /** "Display role members separately": holders get their own section at the top of the member list. */
  hoist: boolean;
  /** Everybody can ping it. Otherwise only who has Mention Everyone. */
  mentionable: boolean;
  /** Permission bitfield as a decimal string. */
  permissions: string;
}

export interface DiscordCreateRoleInput {
  name: string;
  /** Integer colour, e.g. 0x9146ff. */
  color?: number;
  hoist?: boolean;
  mentionable?: boolean;
  /** Audit-log reason, shown in Discord's own audit log. */
  reason?: string;
}

export interface DiscordUser {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
  bot?: boolean;
}

export interface DiscordMember {
  nick: string | null;
  avatar: string | null;
  user: DiscordUser;
  /** The ids of their roles, without @everyone. */
  roles: string[];
  joined_at: string | null;
  /** Since when they boost the server. Null: they don't. */
  premium_since?: string | null;
  /** They still have to accept the server's rules. */
  pending?: boolean;
  /** Timed out until then. Null, missing or in the past: not timed out. */
  communication_disabled_until?: string | null;
}

export interface DiscordMessage {
  id: string;
  author: DiscordUser & { bot?: boolean };
  content: string;
  embeds: Record<string, unknown>[];
  attachments: { id: string; filename: string; size: number; content_type?: string; url: string }[];
  timestamp: string;
  edited_timestamp: string | null;
}

export interface DiscordApplicationCommand {
  id: string;
  name: string;
  description: string;
  /** Present on guild-scoped commands, absent on global ones. */
  guild_id?: string;
}

export interface DiscordInvite {
  code: string;
  channel: { id: string; name: string | null; type: number } | null;
  /** Who made it. Missing on links that Discord itself made, a widget's for example. */
  inviter?: DiscordUser;
  /** How many people joined with it so far. */
  uses: number;
  /** 0 for no limit. */
  max_uses: number;
  /** In seconds, 0 for never. */
  max_age: number;
  temporary: boolean;
  created_at: string;
  expires_at: string | null;
  /** Discord's invite flags as one number. The first bit: a link for guests, who are only there for one voice call. */
  flags?: number;
}
