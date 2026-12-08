import { ACTIVITY_FEED_EVENT_TYPES } from "@repo/supabase/queries/stream/activity-feed-types";
import type { ActivityEvent } from "@/types/stream-analytics";

// stream.online / stream.offline arrive only on rest-api's webhook, which
// doesn't send them to ws-server; the first load shows them.
export const ACTIVITY_FEED_CHANNELS: string[] = ACTIVITY_FEED_EVENT_TYPES.filter(
  (type) => type !== "stream.online" && type !== "stream.offline",
);

/**
 * A ws-server room frame as an Activity feed row, or null for anything else
 * (ws:open / ws:close status frames, types the feed doesn't show). The bot
 * sends the same raw event it stores in stream_events.event_data.
 */
export function activityEventFromFrame(
  msg: unknown,
  streamStartedAt: string | null,
  now: number,
  id: string,
): ActivityEvent | null {
  const frame = msg as { type?: unknown; payload?: unknown } | null;
  if (typeof frame?.type !== "string" || !ACTIVITY_FEED_CHANNELS.includes(frame.type)) return null;
  const startedMs = streamStartedAt ? Date.parse(streamStartedAt) : NaN;
  return {
    id,
    event_type: frame.type,
    event_data: frame.payload ?? {},
    created_at: new Date(now).toISOString(),
    offset_seconds: Number.isNaN(startedMs) ? 0 : Math.max(0, Math.floor((now - startedMs) / 1000)),
  };
}
