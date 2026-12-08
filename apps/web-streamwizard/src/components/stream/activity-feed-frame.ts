import { ACTIVITY_FEED_EVENT_TYPES } from "@repo/supabase/queries/stream/activity-feed-types";
import type { ActivityEvent } from "@/types/stream-analytics";

export const ACTIVITY_FEED_CHANNELS: string[] = [...ACTIVITY_FEED_EVENT_TYPES];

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
