"use client";

import { DISCORD_SERVER_CHANGED_EVENT, discordServerChangedSchema } from "@repo/schemas/discord-live";
import { useEffect, useRef } from "react";
import { connectStatusSocket } from "@/hooks/obs/status-socket";
import { userChannel } from "@/hooks/obs/user-channel";
import { watchChanges } from "./watch-changes";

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
  const latest = useRef(ask);
  useEffect(() => {
    latest.current = ask;
  }, [ask]);

  useEffect(() => {
    if (guildId === null) return;
    const watch = watchChanges({ ask: () => latest.current(), isVisible: () => document.visibilityState === "visible" });
    const closeSocket = connectStatusSocket({
      ...userChannel(event),
      onConnected: watch.connected,
      onMessage: (data) => {
        const changed = serverInMessage(data, event);
        if (changed !== null && (guildId === undefined || changed === guildId)) watch.changed();
      },
    });
    const onVisibility = () => (document.visibilityState === "visible" ? watch.back() : watch.left());
    window.addEventListener("blur", watch.left);
    window.addEventListener("focus", watch.back);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      closeSocket();
      watch.stop();
      window.removeEventListener("blur", watch.left);
      window.removeEventListener("focus", watch.back);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [event, guildId]);
}
