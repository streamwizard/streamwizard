"use client";

import { Suspense, use } from "react";
import type { AnalyticsChannel } from "@repo/supabase/queries/discord/servers/analytics";
import { type CountableChannels, isCounted } from "@/lib/discord/analytics/channels";

interface QuietChannelsProps {
  channels: AnalyticsChannel[];
  names: Promise<CountableChannels>;
  choices: Record<string, boolean>;
}

const NAMED = 5;

function Quiet({ channels, names, choices }: QuietChannelsProps) {
  const answer = use(names);
  if (answer.status === "unread") return null;
  const busy = new Set(channels.filter(({ messages, voice_seconds }) => messages > 0 || voice_seconds > 0).map(({ channel_id }) => channel_id));
  const quiet = answer.channels.filter((channel) => isCounted(channel, choices) && !busy.has(channel.id));
  if (quiet.length === 0) return null;
  const more = quiet.length - NAMED;
  return (
    <p className="text-muted-foreground mt-auto border-t pt-4 text-sm [overflow-wrap:anywhere]">
      Nothing happened in {quiet.slice(0, NAMED).map(({ name }) => name).join(", ")}
      {more > 0 && ` and ${more} more`}. Fewer channels often make a server feel busier.
    </p>
  );
}

/** The channels that count and where nothing happened, once Discord told us which there are. */
export function QuietChannels(props: QuietChannelsProps) {
  return (
    <Suspense fallback={null}>
      <Quiet {...props} />
    </Suspense>
  );
}
