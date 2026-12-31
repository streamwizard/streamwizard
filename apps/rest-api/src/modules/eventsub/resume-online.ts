import { StreamOnlineEventSchema } from "@repo/schemas/eventsub/stream";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listPendingOnline } from "@repo/supabase/queries/stream/live-status";
import { TwitchApi } from "@repo/twitch-api";
import { createIntervalJob } from "@/lib/interval-job";
import { handleStreamOnline } from "@/modules/eventsub/handlers/stream-online";

/** Older than this and the stream has other traces, or is over. */
const MAX_AGE_MS = 60 * 60_000;

/**
 * An event kept for this long has nobody working on it: a handler gives up
 * after its waits (110 seconds) and five questions to Twitch of at most 15.
 */
const LEFT_BEHIND_MS = 4 * 60_000;

const PASS_INTERVAL_MS = 60_000;

type Handle = typeof handleStreamOnline;

/**
 * Handles the streams that went live but weren't handled yet, and returns how
 * many. Asks Twitch again first, so one that ended meanwhile isn't marked live.
 */
async function handleKept(handle: Handle, before?: Date): Promise<number> {
  const events = await listPendingOnline(supabase, new Date(Date.now() - MAX_AGE_MS), before);
  await Promise.all(
    events.map(async ({ event: kept, userId }) => {
      try {
        const event = StreamOnlineEventSchema.parse(kept);
        await handle(event, {
          twitchApi: new TwitchApi(event.broadcaster_user_id),
          userId,
          happenedBy: new Date(event.started_at),
        });
      } catch (error) {
        reportError(error, "eventsub.resume-online", { userId });
      }
    }),
  );
  return events.length;
}

/** At the start: every stream that went live just before the restart. Never throws. */
export async function resumePendingOnline(handle: Handle = handleStreamOnline): Promise<void> {
  try {
    const count = await handleKept(handle);
    if (count > 0) console.log(`[stream.online] Picked up ${count} event(s) from before the restart`);
  } catch (error) {
    reportError(error, "eventsub.resume-online");
  }
}

/**
 * After the start: the events another process got and never finished. During a
 * deploy the old one can still get stream.online after this one started, and
 * stop before Twitch lists the stream.
 */
export function createPendingOnlineJob(handle: Handle = handleStreamOnline) {
  return createIntervalJob({
    name: "pending-online",
    firstDelayMs: PASS_INTERVAL_MS,
    intervalMs: PASS_INTERVAL_MS,
    pass: () => handleKept(handle, new Date(Date.now() - LEFT_BEHIND_MS)),
    onDone: (count) => {
      if (count > 0) console.log(`[pending-online] Picked up ${count} event(s) nobody finished`);
    },
    errorContext: "pending-online: pass",
  });
}

export const pendingOnline = createPendingOnlineJob();
