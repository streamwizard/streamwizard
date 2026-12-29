"use client";

import { startTransition, useCallback } from "react";
import { showDiscordServerNow } from "@/actions/discord/live";
import { useDiscordChanges } from "@/hooks/discord/use-discord-changes";

/**
 * Keeps the page of a server up to date while it is open: a channel or role
 * made in Discord is in the pickers a moment later. What somebody is typing
 * stays, as it does after a save.
 */
export function LiveServer({ guildId }: { guildId: string }) {
  const ask = useCallback(
    () =>
      new Promise<void>((resolve, reject) => {
        // In a transition the page stays as it is until the new one is there.
        startTransition(() => showDiscordServerNow(guildId).then(resolve, reject));
      }),
    [guildId],
  );
  useDiscordChanges(guildId, ask);
  return null;
}
