"use client";

import { useEffect } from "react";
import { supabase } from "@repo/supabase/next/client";
import { subscribeToWsRoomWith } from "@repo/ui/overlay";
import { env } from "@/lib/env";
import type { ActivityEvent } from "@/types/stream-analytics";
import { ACTIVITY_FEED_CHANNELS, activityEventFromFrame } from "./activity-feed-frame";

const room = {
  // Its own key: a shared key would hand this connection's `channels` filter
  // to whichever subscriber connected first (see use-deck-chat-room).
  roomKey: "activity-feed",
  wsUrl: env.NEXT_PUBLIC_WS_SERVER_URL,
  channels: ACTIVITY_FEED_CHANNELS,
  getToken: async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? "";
  },
};

interface ActivityFeedLiveListenerProps {
  /** ISO start of the live stream, for each event's time into the stream. */
  streamStartedAt: string | null;
  onNewEvent: (event: ActivityEvent) => void;
}

/**
 * Live EventSub events for the Activity feed, from the user's ws-server room.
 * Events during a disconnect are not replayed; a page reload shows them.
 */
export function ActivityFeedLiveListener({ streamStartedAt, onNewEvent }: ActivityFeedLiveListenerProps) {
  useEffect(() => {
    if (!room.wsUrl) return;
    return subscribeToWsRoomWith(room, (msg) => {
      const event = activityEventFromFrame(msg, streamStartedAt, Date.now(), crypto.randomUUID());
      if (event) onNewEvent(event);
    });
  }, [streamStartedAt, onNewEvent]);

  return null;
}
