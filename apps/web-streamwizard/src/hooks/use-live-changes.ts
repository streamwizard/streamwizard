"use client";

import { useEffect, useRef } from "react";
import { connectStatusSocket } from "@/hooks/obs/status-socket";
import { userChannel } from "@/hooks/obs/user-channel";
import { watchChanges } from "./watch-changes";

/**
 * Asks again when a message of this kind comes in on the live connection, and
 * when they come back to this tab, which also works while that connection is
 * down. `event` null listens to nothing. `isMine`: whether this message is
 * about what is on the page.
 */
export function useLiveChanges(event: string | null, isMine: (data: string) => boolean, ask: () => Promise<void>): void {
  const latest = useRef({ ask, isMine });
  useEffect(() => {
    latest.current = { ask, isMine };
  }, [ask, isMine]);

  useEffect(() => {
    if (event === null) return;
    const watch = watchChanges({ ask: () => latest.current.ask(), isVisible: () => document.visibilityState === "visible" });
    const closeSocket = connectStatusSocket({
      ...userChannel(event),
      onConnected: watch.connected,
      onMessage: (data) => {
        if (latest.current.isMine(data)) watch.changed();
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
  }, [event]);
}

/** The kind of a message on the live connection, or null when it can't be read. */
export function messageType(data: string): unknown {
  try {
    return (JSON.parse(data) as { type?: unknown } | null)?.type ?? null;
  } catch {
    return null;
  }
}
