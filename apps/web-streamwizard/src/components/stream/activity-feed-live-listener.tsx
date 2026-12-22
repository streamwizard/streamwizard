"use client";

import { useEffect, useMemo } from "react";
import { supabase } from "@repo/supabase/next/client";
import { subscribeToWsRoomWith } from "@repo/ui/overlay";
import { env } from "@/lib/env";
import { useSession } from "@/providers/session-provider";
import type { ActivityEvent } from "@/types/stream-analytics";
import { ACTIVITY_FEED_CHANNELS, activityEventFromFrame } from "./activity-feed-frame";

let nextId = 0;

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
  const user = useSession();

  const room = useMemo(
    () => ({
      // Its own key: a shared key would hand this connection's `channels`
      // filter to whichever subscriber connected first (see use-deck-chat-room).
      roomKey: `activity-feed:${user.id}`,
      wsUrl: env.NEXT_PUBLIC_WS_SERVER_URL,
      channels: ACTIVITY_FEED_CHANNELS,
      getToken: async () => {
        const { data } = await supabase.auth.getSession();
        return data.session?.access_token ?? "";
      },
    }),
    [user.id],
  );

  useEffect(() => {
    if (!room.wsUrl) return;
    return subscribeToWsRoomWith(room, (msg) => {
      // A counter, not crypto.randomUUID(): that throws on plain-HTTP LAN origins.
      const event = activityEventFromFrame(msg, streamStartedAt, Date.now(), `live-${++nextId}`);
      if (event) onNewEvent(event);
    });
  }, [room, streamStartedAt, onNewEvent]);

  return null;
}
