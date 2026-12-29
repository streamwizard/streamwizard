"use client";

import { startTransition, useCallback, useState } from "react";
import { readDiscordChoicesNow } from "@/actions/discord/live";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";
import { useDiscordChanges } from "./use-discord-changes";

/** The Discord servers the builder got from its page, kept up to date while it is open. */
export function useLiveChoices(fromPage: DiscordOptions): DiscordOptions {
  // `over`: what the page had then. A page that was drawn again is newer than this.
  const [live, setLive] = useState<{ over: DiscordOptions; now: DiscordOptions } | null>(null);

  const ask = useCallback(async () => {
    const now = await readDiscordChoicesNow();
    if (!now) return;
    // In a transition the pickers keep their list until the new one is there.
    startTransition(() => setLive({ over: fromPage, now: { servers: now.servers, choices: Promise.resolve(now.choices) } }));
  }, [fromPage]);
  // Without a server nothing can change in one.
  useDiscordChanges(fromPage.servers?.length === 0 ? null : undefined, ask);

  return live?.over === fromPage ? live.now : fromPage;
}
