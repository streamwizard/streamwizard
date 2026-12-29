import type { RoleRefusal } from "@repo/discord-api/role-rules";

/** A text or announcement channel of one of the streamer's Discord servers, for the builder's pickers. */
export interface ChannelChoice {
  id: string;
  /** With the # in front, as Discord shows it. */
  name: string;
  /** The category it's in. */
  category: string | null;
  /** Other servers can follow it. */
  isAnnouncement: boolean;
}

/** A tag that posts in a forum can have. */
export interface ForumTagChoice {
  id: string;
  name: string;
  /** Only moderators can use it, so the bot needs Manage Threads for it. */
  moderated: boolean;
}

export interface ForumChoice {
  id: string;
  name: string;
  /** The category it's in. */
  category: string | null;
  tags: ForumTagChoice[];
  /** Every post in it must have a tag. */
  needsTag: boolean;
}

/** A voice or stage channel. */
export interface VoiceChoice {
  id: string;
  name: string;
  /** The category it's in. */
  category: string | null;
}

export interface RoleChoice {
  id: string;
  name: string;
  /** Its colour in Discord as a CSS hex string. Null when it has none. */
  color: string | null;
  /** Why the bot may not give or take it, as a sentence. Null when it may. */
  notAllowed: string | null;
}

export interface DiscordServerRef {
  id: string;
  name: string;
}

/** One server's channels, forums, voice channels and roles. */
export interface DiscordServerChoices extends DiscordServerRef {
  channels: ChannelChoice[];
  forums: ForumChoice[];
  voices: VoiceChoice[];
  roles: RoleChoice[];
  /** Why there are no lists, as a sentence. Null when Discord gave them, so only then a missing id is really gone. */
  problem: string | null;
}

/** What the builder knows about the streamer's Discord. */
export interface DiscordOptions {
  /** The servers the bot works in for them. Null when that couldn't be read. */
  servers: DiscordServerRef[] | null;
  /** Their channels, forums, voice channels and roles. Asked from Discord while the page is already there, and never rejects. */
  choices: Promise<DiscordServerChoices[]>;
}

/** The slash commands of the account next to those of this workflow. */
export interface CommandUsage {
  /** The names of the ones other workflows have on. */
  others: string[];
  max: number;
}

export const NO_DISCORD: DiscordOptions = { servers: [], choices: Promise.resolve([]) };

/** Why the bot may not give this role, short enough to stand under its name in a list. */
export const ROLE_REFUSALS: Record<RoleRefusal | "actor_missing", string> = {
  missing: "This role doesn't exist any more.",
  everyone: "Everybody already has it.",
  managed: "Discord or another app gives this one itself.",
  reserved: "This is a staff role in the bot, so it can't be given out.",
  powerful: "It can moderate or change your server, so it can't be given out.",
  bot_unknown: "We can't see the bot's own roles right now. Try again in a minute.",
  bot_no_manage_roles: "The bot needs the Manage Roles permission in your server.",
  bot_too_low: "It's above the bot's own role. Drag the bot's role higher in your server settings.",
  actor_no_manage_roles: "The Discord account that added the bot may not give roles.",
  actor_too_low: "The Discord account that added the bot may not give this one: it's not below their highest role.",
  actor_missing: "The Discord account that added the bot isn't in this server any more.",
};
