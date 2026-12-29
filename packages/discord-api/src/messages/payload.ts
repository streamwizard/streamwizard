import type { DiscordActionRow, DiscordButtonEmoji, DiscordMessageComponent } from "./components";

// Minimal shapes for the Discord message-create REST schema — just enough for
// what we send, without pulling in discord.js (this package is REST-only, no
// gateway connection).
export interface DiscordEmbed {
  title?: string;
  description?: string;
  /** Makes the title a link. */
  url?: string;
  color?: number;
  author?: { name: string; url?: string; icon_url?: string };
  thumbnail?: { url: string };
  image?: { url: string };
  fields?: { name: string; value: string; inline?: boolean }[];
  footer?: { text: string };
  /** ISO 8601 — Discord renders it localized under the embed. */
  timestamp?: string;
}

/**
 * Who a message may ping. `parse: []` plus explicit ids is the safe shape:
 * only the listed users and roles get a notification, whatever the content
 * says. @everyone and @here only ping with `parse: ["everyone"]`.
 */
export interface DiscordAllowedMentions {
  parse?: ("users" | "roles" | "everyone")[];
  users?: string[];
  roles?: string[];
}

/** Text, embeds and up to 5 rows of buttons. */
interface DiscordClassicMessage {
  content?: string;
  embeds?: DiscordEmbed[];
  components?: DiscordActionRow[];
  /** DiscordMessageFlag values, combined. */
  flags?: number;
  allowed_mentions?: DiscordAllowedMentions;
}

/** A new-style message: components only. Discord refuses it with content or embeds. */
interface DiscordComponentsMessage {
  /** Must hold DiscordMessageFlag.IsComponentsV2. */
  flags: number;
  components: DiscordMessageComponent[];
  content?: never;
  embeds?: never;
  allowed_mentions?: DiscordAllowedMentions;
}

/** What a message says, for an edit or the first message of a forum post. */
export type DiscordMessageBody = DiscordClassicMessage | DiscordComponentsMessage;

/** A poll in a new message. Discord counts the votes and ends it by itself; nobody can change it afterwards. */
export interface DiscordPollInput {
  /** Up to 300 characters. */
  question: { text: string };
  /** 1 to 10, each up to 55 characters. */
  answers: { poll_media: { text: string; emoji?: DiscordButtonEmoji } }[];
  /** In hours, up to 768 (32 days). */
  duration: number;
  allow_multiselect: boolean;
}

/** A new message. */
export type DiscordMessagePayload = DiscordMessageBody & {
  /** Needs Create Polls in the channel. */
  poll?: DiscordPollInput;
  /** Marks this very message, up to 25 characters (see discordNonce). */
  nonce?: string;
  /** With a nonce: when the bot sent a message with the same one in the last few minutes, Discord gives that one back and posts nothing. */
  enforce_nonce?: boolean;
};
