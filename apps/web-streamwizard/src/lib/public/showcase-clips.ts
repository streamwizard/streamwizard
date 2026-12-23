import "server-only";
import { unstable_cache } from "next/cache";
import { reportError } from "@repo/sentry";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getHiddenShowcaseChannels, getShowcaseClips as queryShowcaseClips } from "@repo/supabase/queries/clips/clips";
import { formatClipDuration } from "@/lib/format";
import { getGameNames } from "@/lib/twitch/twitch-games";
import { fallbackClipCards, type RealClipCard } from "@/components/public/home/demo-data";
import { SHOWCASE_CLIPS_TAG } from "@/lib/public/showcase-clips-tag";

/*
 * Clips for the landing-page marquee, via the get_showcase_clips RPC (top
 * clips by views, capped per broadcaster so one channel cannot fill the row).
 *
 * The public routes render dynamically (the CSP nonce in JsonLd reads
 * headers()), so the hourly refresh lives on this data call, not the page:
 * unstable_cache serves the same result to every visitor and re-runs the RPC
 * at most once an hour. Service role on purpose: clip rows are readable by
 * their owner only, the cookie-bound server client cannot be used inside
 * unstable_cache, and the function returns only public clip columns (no
 * account ids).
 *
 * A streamer can keep their clips off these pages (Settings → Preferences,
 * user_preferences.show_clips_publicly). Saving it off empties this cache.
 */

/* Clips the marquee scrolls and the filter demo below it works on. */
const SHOWCASE_SIZE = 12;

/* next.config.ts images.remotePatterns; anything else would crash next/image. */
const ALLOWED_THUMBNAIL_HOSTS = new Set([
  "static-cdn.jtvnw.net",
  "vod-secure.twitch.tv",
  "clips-media-assets2.twitch.tv",
]);

function isRenderableThumbnail(url: string): boolean {
  try {
    return ALLOWED_THUMBNAIL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The fixed example clips, without the channels that keep theirs off our
 * public pages. None at all when that can't be checked: off always means off,
 * and the sections leave themselves out without clips.
 */
async function exampleClips(): Promise<RealClipCard[]> {
  try {
    const names = [...new Set(fallbackClipCards.map((clip) => clip.broadcaster))];
    const hidden = await getHiddenShowcaseChannels(createAdminClient(), names);
    return fallbackClipCards.filter((clip) => !hidden.has(clip.broadcaster.toLowerCase()));
  } catch (error) {
    reportError(error, "showcase-clips.examples");
    return [];
  }
}

async function fetchShowcaseClips(size = SHOWCASE_SIZE, perBroadcaster = 2): Promise<RealClipCard[]> {
  try {
    const rows = await queryShowcaseClips(createAdminClient(), size, perBroadcaster);
    const usable = rows.filter((row) => isRenderableThumbnail(row.thumbnail_url)).slice(0, size);
    /* Clip rows store game_id, never game_name; the clips demo filters by
     * category, so resolve the names once per refresh. */
    const gameNames = await getGameNames(usable.map((row) => row.game_id ?? ""));

    const live = usable.map((row) => ({
      id: row.twitch_clip_id,
      title: row.title.trim(),
      creator: row.creator_name,
      broadcaster: row.broadcaster_name,
      duration: formatClipDuration(Number(row.duration ?? 0)),
      views: row.view_count,
      thumbnailUrl: row.thumbnail_url,
      url: row.url,
      embedUrl: row.embed_url,
      createdAt: row.created_at_twitch,
      category: (row.game_id && gameNames[row.game_id]) || null,
    }));

    // A short marquee looks broken (few broadcasters in the DB, e.g. a fresh
    // local stack), so live clips come first and the snapshot pads the rest.
    if (live.length >= size) return live;
    const seen = new Set(live.map((clip) => clip.id));
    return [...live, ...(await exampleClips()).filter((clip) => !seen.has(clip.id))].slice(0, size);
  } catch {
    return exampleClips();
  }
}

export const getShowcaseClips = unstable_cache(() => fetchShowcaseClips(), ["showcase-clips", "v5"], {
  revalidate: 3600,
  tags: [SHOWCASE_CLIPS_TAG],
});

/**
 * A deeper pool for the overlays page's clips rotator, which needs a rotation
 * rather than a row: it drops every clip Twitch will not hand it a video for,
 * so it has to start with more than it means to play.
 *
 * `p_per_broadcaster` goes to the function's own ceiling of 5. The marquee
 * keeps its 2 so one channel cannot fill it, but the rotator is showing what
 * a single streamer's folder looks like, where several clips from the same
 * channel is the honest picture.
 */
export const getRotatorClips = unstable_cache(() => fetchShowcaseClips(24, 5), ["rotator-clips", "v1"], {
  revalidate: 3600,
  tags: [SHOWCASE_CLIPS_TAG],
});
