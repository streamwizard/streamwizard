import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  getLatestSocialChannelDay,
  upsertSocialChannelDays,
  upsertSocialChannelSnapshot,
  upsertSocialPosts,
  upsertSocialTrafficDays,
} from "@repo/supabase/queries/social-stats/social-stats";
import { env } from "@/env";
import { createYouTubeApi } from "@/modules/social-stats/youtube/client";
import { syncYouTube, type YouTubeStore } from "@/modules/social-stats/youtube/sync";

/**
 * Pulls StreamWizard's own social stats into Supabase. The numbers are
 * daily, so a pass every 6 hours is plenty: today's totals stay fresh and
 * the analytics days settle. Every pass overwrites by day, so a restart
 * running an extra pass is harmless.
 */
const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Let the process settle before the first pass. */
const FIRST_SYNC_DELAY_MS = 2 * 60 * 1000;

/** One platform's pass. Resolves to a short summary for the log, or null when there was nothing to sync. */
export interface PlatformSync {
  platform: string;
  run: () => Promise<string | null>;
}

export interface SocialStatsSyncDeps {
  platforms: PlatformSync[];
  intervalMs?: number;
  firstDelayMs?: number;
}

export function createSocialStatsSync(deps: SocialStatsSyncDeps) {
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;

  /** Runs every platform; one failing doesn't stop the others. */
  async function runAll(): Promise<void> {
    for (const { platform, run } of deps.platforms) {
      try {
        const summary = await run();
        if (summary) console.log(`[social-stats] ${platform}: ${summary}`);
        else console.warn(`[social-stats] ${platform}: no channel found for this account`);
      } catch (error) {
        reportError(error, "social-stats.sync", { platform });
      }
    }
  }

  function sync(): Promise<void> {
    inFlight ??= runAll().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function start(): void {
    if (timer) return;
    firstTimer = setTimeout(() => void sync(), deps.firstDelayMs ?? FIRST_SYNC_DELAY_MS);
    firstTimer.unref?.();
    timer = setInterval(() => void sync(), deps.intervalMs ?? SYNC_INTERVAL_MS);
    timer.unref?.();
  }

  /** Stops the timers and waits for a pass that is already running. */
  async function stop(): Promise<void> {
    if (firstTimer) clearTimeout(firstTimer);
    if (timer) clearInterval(timer);
    firstTimer = null;
    timer = null;
    await inFlight;
  }

  return { sync, start, stop };
}

const youtubeStore: YouTubeStore = {
  latestDay: (channelId) => getLatestSocialChannelDay(supabase, "youtube", channelId),
  saveChannelDays: (rows) => upsertSocialChannelDays(supabase, rows),
  saveChannelSnapshot: (row) => upsertSocialChannelSnapshot(supabase, row),
  saveTrafficDays: (rows) => upsertSocialTrafficDays(supabase, rows),
  savePosts: (posts, snapshots) => upsertSocialPosts(supabase, posts, snapshots),
};

function livePlatforms(): PlatformSync[] {
  const platforms: PlatformSync[] = [];
  if (env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET && env.YOUTUBE_REFRESH_TOKEN) {
    const credentials = {
      clientId: env.YOUTUBE_CLIENT_ID,
      clientSecret: env.YOUTUBE_CLIENT_SECRET,
      refreshToken: env.YOUTUBE_REFRESH_TOKEN,
    };
    platforms.push({
      platform: "youtube",
      run: async () => {
        // A new client per pass, so it starts with a fresh access token.
        const result = await syncYouTube({ api: createYouTubeApi(credentials), store: youtubeStore });
        return result && `${result.videos} videos, ${result.days} days, ${result.trafficRows} traffic rows`;
      },
    });
  }
  return platforms;
}

const platforms = livePlatforms();

/** Null (off) unless at least one platform's credentials are set. */
export const socialStatsSync = platforms.length ? createSocialStatsSync({ platforms }) : null;
