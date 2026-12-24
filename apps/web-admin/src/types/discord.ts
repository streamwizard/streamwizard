import type { DiscordActionResult } from "@/lib/discord/action";

// What the Discord dashboard's actions and loaders hand to its components.

/** A server member from the member search, for adding someone to a ticket or handing it over. */
export interface MemberSearchResult {
  id: string;
  name: string;
  username: string;
}

/** Removing a ticket category or product. */
export interface TicketOptionRemoveResult extends DiscordActionResult {
  /** "archived" when tickets still use it, so it was hidden instead of deleted. */
  outcome?: "deleted" | "archived";
}

/** A streamer's Discord server on the staff page. */
export interface StreamerServer {
  guildId: string;
  /** Null when only the block is left of it. */
  name: string | null;
  iconUrl: string | null;
  owner: { userId: string; name: string; avatarUrl: string | null } | null;
  /**
   * - active: the bot may start things there
   * - ended: the bot is in it, but only finishes what is running
   * - removed: the bot is out, its settings are still kept
   * - off: staff turned the bot off there, whatever else is true
   */
  state: "active" | "ended" | "removed" | "off";
  /** Why an ended server ended. Null for the other states, and when it changed while we looked. */
  endReason: "access_lost" | "owner_banned" | "no_invite" | null;
  botIsIn: boolean;
  /** Null when only the block is left of it. */
  addedAt: string | null;
  endedAt: string | null;
  removedAt: string | null;
  block: { reason: string; at: string; by: string | null } | null;
  /** What doesn't work there now, oldest first. */
  problems: { feature: string; code: string; subjectId: string; detail: string | null; since: string }[];
}
