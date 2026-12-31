import { supabase } from "@repo/supabase";
import { listLivePostsLeftOpen } from "@repo/supabase/queries/discord/live";
import { createIntervalJob } from "@/lib/interval-job";
import { reportThrottled } from "@/lib/report-throttled";
import { endLivePost, LIVE_POST_COOLDOWN_MS } from "@/modules/discord-live/posts";

/**
 * Ends the go-live posts that still say live after their stream. stream.offline
 * edits the message once; when Discord doesn't answer then, or the process
 * stops, the row stays open and this pass tries again.
 */
const SWEEP_INTERVAL_MS = 5 * 60_000;
const FIRST_SWEEP_DELAY_MS = 60_000;

/** A younger post can go on for a stream that comes back, so it is left alone. */
const MIN_AGE_MS = LIVE_POST_COOLDOWN_MS + 2 * 60_000;

/** A stream on Twitch lasts two days at most, so every post gets at least a day of tries. */
const GIVE_UP_AFTER_MS = 3 * 24 * 60 * 60_000;

/** Returns how many posts were ended. */
export async function endPostsLeftOpen(signal: AbortSignal): Promise<number> {
  const now = Date.now();
  const left = await listLivePostsLeftOpen(supabase, { after: new Date(now - GIVE_UP_AFTER_MS), before: new Date(now - MIN_AGE_MS) });
  let ended = 0;
  for (const { post, endedAt } of left) {
    if (signal.aborted) break;
    try {
      await endLivePost(post, endedAt);
      ended++;
    } catch (error) {
      reportThrottled(error, "discord-live-posts: end", { broadcasterId: post.broadcaster_id });
    }
  }
  return ended;
}

export const livePostSweeper = createIntervalJob({
  name: "discord-live-posts",
  firstDelayMs: FIRST_SWEEP_DELAY_MS,
  intervalMs: SWEEP_INTERVAL_MS,
  pass: endPostsLeftOpen,
  onDone: (ended) => {
    if (ended > 0) console.log(`[discord-live-posts] ended ${ended} post(s) that still said live`);
  },
  errorContext: "discord-live-posts: sweep",
});
