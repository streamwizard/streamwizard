import { StreamOnlineEventSchema } from "@repo/schemas/eventsub/stream";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listPendingOnline } from "@repo/supabase/queries/stream/live-status";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";
import { TwitchApi } from "@repo/twitch-api";
import { handleStreamOnline } from "@/modules/eventsub/handlers/stream-online";

/** Older than this and the stream has other traces, or is over. */
const MAX_AGE_MS = 60 * 60_000;

/**
 * Handles the streams that went live just before a restart. Asks Twitch again
 * first, so one that ended meanwhile isn't marked live. Never throws.
 */
export async function resumePendingOnline(handle: typeof handleStreamOnline = handleStreamOnline): Promise<void> {
  try {
    const events = await listPendingOnline(supabase, new Date(Date.now() - MAX_AGE_MS));
    await Promise.all(
      events.map(async (row) => {
        const event = StreamOnlineEventSchema.parse(row);
        try {
          await handle(event, new TwitchApi(event.broadcaster_user_id), new Date(event.started_at));
        } catch (error) {
          reportBroadcasterError(supabase, error, "eventsub.resume-online", event.broadcaster_user_id);
        }
      }),
    );
    if (events.length > 0) console.log(`[stream.online] Picked up ${events.length} event(s) from before the restart`);
  } catch (error) {
    reportError(error, "eventsub.resume-online");
  }
}
