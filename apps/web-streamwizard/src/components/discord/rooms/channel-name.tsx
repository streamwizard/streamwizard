"use client";

import { Suspense } from "react";
import { useServerOptions } from "@/components/discord/parts/server-options";

function FromDiscord({ channelId }: { channelId: string }) {
  const answer = useServerOptions();
  // Without an answer nobody knows, so it isn't called deleted.
  if (answer.status === "unread") return "A channel in your server";
  return answer.channels.find(({ value }) => value === channelId)?.label ?? "Hidden or deleted channel";
}

/** The name a channel has in Discord, while the page doesn't wait for it. */
export function ChannelName({ channelId }: { channelId: string }) {
  return (
    <Suspense fallback="Asking Discord…">
      <FromDiscord channelId={channelId} />
    </Suspense>
  );
}
