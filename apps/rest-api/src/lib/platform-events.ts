import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { supabase } from "@repo/supabase";
import { getPlatformEventIdentityByTwitchUserId, logPlatformEvent } from "@repo/supabase/queries/platform/events";
import type { StreamOnlineFailureReason } from "@repo/types/platform-events";

// Emitters for the Discord log channel (SW-334) from rest-api. Never throw:
// the thing being logged already happened, and an EventSub handler must not
// fail because a log row didn't land.

/**
 * stream.online arrived but the handler gave up: Twitch never listed the
 * stream, or it went offline while we waited. No stream row, no live status,
 * no viewer polling. A missing VOD is not a failure: the stream is tracked
 * without one and the video id is backfilled later.
 */
export async function logStreamOnlineFailed(
  broadcasterId: string,
  reason: StreamOnlineFailureReason,
  streamId: string | null,
  waitedSeconds: number | null = null,
): Promise<void> {
  try {
    const { userId, identity } = await getPlatformEventIdentityByTwitchUserId(supabase, broadcasterId);
    await logPlatformEvent(
      supabase,
      { type: "stream.online_failed", subjectUserId: userId, payload: { ...identity, reason, stream_id: streamId, waited_seconds: waitedSeconds } },
      "rest-api platform-events: stream.online_failed",
      { userId, reason },
    );
  } catch (error) {
    reportBroadcasterError(supabase, error, "rest-api platform-events: stream.online_failed", broadcasterId, { reason });
  }
}
