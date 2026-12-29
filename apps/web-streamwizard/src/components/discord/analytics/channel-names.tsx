"use client";

import { Suspense, use } from "react";
import { type CountableChannels, channelName } from "@/lib/discord/analytics/channels";

function Name({ id, channels }: { id: string; channels: Promise<CountableChannels> }) {
  return <>{channelName(use(channels), id)}</>;
}

/** A channel by its name, once Discord told us. */
export function CountedChannelName(props: { id: string; channels: Promise<CountableChannels> }) {
  return (
    <Suspense fallback="…">
      <Name {...props} />
    </Suspense>
  );
}
