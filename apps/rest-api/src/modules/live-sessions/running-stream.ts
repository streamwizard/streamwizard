import { supabase } from "@repo/supabase";
import { hasIngestSessionSince } from "@repo/supabase/queries/ingest/user-sessions";
import { getLiveStreamOfUser } from "@repo/supabase/queries/stream/live-status";

// A failed payment (a past_due plan) doesn't end a stream that is already
// running, and starts no new one. What counts as running is decided here.

/** How long a sender that lost its connection has to come back. */
const RECONNECT_MS = 5 * 60_000;

/**
 * Whether the account is in the middle of a stream that came in through our
 * ingest: a session is open or ended just now or, while its Twitch channel is
 * live, ended during that broadcast. So a phone that was gone for a while can
 * come back. Throws when it can't be read.
 */
export async function streamIsRunning(userId: string): Promise<boolean> {
  const broadcast = await getLiveStreamOfUser(supabase, userId);
  const reconnectFrom = Date.now() - RECONNECT_MS;
  const since = Math.min(broadcast?.startedAt?.getTime() ?? reconnectFrom, reconnectFrom);
  return hasIngestSessionSince(supabase, userId, new Date(since));
}

/**
 * Whether stopping the account's Cloud OBS now could end a stream: its Twitch
 * channel is live, or a stream comes in. We don't see a stream to another
 * platform that uses neither. Throws when it can't be read.
 */
export async function mayBeLiveFromCloudObs(userId: string): Promise<boolean> {
  return (await getLiveStreamOfUser(supabase, userId)) !== null || (await streamIsRunning(userId));
}
