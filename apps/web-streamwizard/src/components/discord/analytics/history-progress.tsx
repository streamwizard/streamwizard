"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { DISCORD_ACTIVITY_EVENT } from "@repo/schemas/discord-live";
import { Card } from "@repo/ui/components/ui/card";
import { Progress } from "@repo/ui/components/ui/progress";
import { useServerMessages } from "@/hooks/discord/use-discord-changes";
import { type HistoryState, progressText } from "@/lib/discord/analytics/history";

/** While the bot reads the last 30 days. The page is drawn again after each channel. Null: it still has to start. */
export function HistoryProgress({ guildId, history }: { guildId: string; history: HistoryState | null }) {
  const router = useRouter();
  const again = useCallback(async () => router.refresh(), [router]);
  useServerMessages(DISCORD_ACTIVITY_EVENT, guildId, again);
  const { done, total } = history ?? { done: 0, total: null };

  return (
    <Card className="gap-3 p-4 text-sm">
      <div className="space-y-1">
        <p className="font-medium" data-record="true">
          We&apos;re reading your last 30 days
        </p>
        <p role="status" className="text-muted-foreground tabular-nums">
          {progressText({ done, total })} The numbers fill in by themselves, also when you leave this page.
        </p>
      </div>
      <Progress value={total ? (done / total) * 100 : 0} aria-label="Channels that are read" />
    </Card>
  );
}
