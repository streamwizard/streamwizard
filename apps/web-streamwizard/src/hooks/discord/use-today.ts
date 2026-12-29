"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { DISCORD_ACTIVITY_EVENT } from "@repo/schemas/discord-live";
import { readDiscordToday } from "@/actions/discord/analytics";
import type { TodayAnalytics } from "@/server/discord/analytics/load";
import { useServerMessages } from "./use-discord-changes";

/** Today's numbers from the page, kept up to date while it is open: the bot says when it saved something. */
export function useToday(guildId: string, fromPage: TodayAnalytics): TodayAnalytics {
  const router = useRouter();
  // `over`: what the page had then. A page that was drawn again is newer than this.
  const [live, setLive] = useState<{ over: TodayAnalytics; now: TodayAnalytics } | null>(null);

  const ask = useCallback(async () => {
    const answer = await readDiscordToday({ guildId });
    // The page keeps what it has, and asks again when the bot saves something else.
    if (!answer.success) return;
    setLive({ over: fromPage, now: answer.today });
    // After midnight yesterday is one of the whole days.
    if (answer.today.day !== fromPage.day) router.refresh();
  }, [fromPage, guildId, router]);
  useServerMessages(DISCORD_ACTIVITY_EVENT, guildId, ask);

  return live?.over === fromPage ? live.now : fromPage;
}
