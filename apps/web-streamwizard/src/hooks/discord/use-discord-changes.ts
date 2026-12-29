"use client";

import { DISCORD_SERVER_CHANGED_EVENT, discordServerChangedSchema } from "@repo/schemas/discord-live";
import { useLiveChanges } from "@/hooks/use-live-changes";

/** The server a message of the bot is about, or null when it is another kind of message. */
export function serverInMessage(data: string, event: string): string | null {
  try {
    const { type, payload } = JSON.parse(data) as { type?: unknown; payload?: unknown };
    if (type !== event) return null;
    return discordServerChangedSchema.safeParse(payload).data?.guild_id ?? null;
  } catch {
    return null;
  }
}

/**
 * Asks again when something changed in Discord: when the bot says so, and when
 * they come back to this tab, which also works while the bot or the live
 * connection is down. `guildId`: only that server; undefined is all of theirs,
 * and null is none.
 */
export function useDiscordChanges(guildId: string | undefined | null, ask: () => Promise<void>): void {
  useServerMessages(DISCORD_SERVER_CHANGED_EVENT, guildId, ask);
}

/** The same for another message of the bot that only says which server it is about. */
export function useServerMessages(event: string, guildId: string | undefined | null, ask: () => Promise<void>): void {
  const isMine = (data: string) => {
    const changed = serverInMessage(data, event);
    return changed !== null && (guildId === undefined || changed === guildId);
  };
  useLiveChanges(guildId === null ? null : event, isMine, ask);
}
