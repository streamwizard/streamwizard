"use server";

import {
  clipCursorAfter,
  fetchNextClips,
  resolveClipScope,
  skipOrder,
  type ClipCursor,
  type RotationClipRow,
} from "@repo/supabase/queries/clips/clip-rotation";
import { getClipFolderJunctions } from "@repo/supabase/queries/clips/clips";
import { clipCursorSchema, excludedClipIdsSchema } from "@repo/schemas/clip-rotation";
import { activeClipSourceFilters, slimClipsWidgetItemConfig } from "@repo/ui/overlay";
import { TtlCache } from "@repo/ttl-cache";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { reportError } from "@repo/sentry";
import { ClipUnavailableError, getClipDownloadUrl } from "@/lib/clip-download-url";
import { isUuid, resolveOverlayItem, type AuthorizedOverlayItem } from "@/lib/overlay-item-auth";
import { overlayTokenSchema } from "@/schemas/overlay-token";
import { guidSchema } from "@repo/schemas/ids";
import { z } from "zod";

/** Minimal clip identity for Twitch Helix downloads (broadcaster id from clips row). */
type PlaylistClip = {
  twitchClipId: string;
  broadcasterId: string;
};

type OverlayClipForDisplay = PlaylistClip & {
  id: string;
  title: string;
  creator_name: string;
  game_name: string | null;
  created_at_twitch: string;
  view_count: number | null;
  duration: number | null;
};

type PlayableClip = {
  clip: OverlayClipForDisplay;
  /**
   * Twitch's signed MP4 URL, already minted — saves the caller a round trip.
   * The player loads it straight from Twitch's CDN.
   */
  videoUrl: string;
  cursor: ClipCursor;
};

type NextOverlayClip =
  | PlayableClip
  | {
      clip: null;
      /** `empty`: nothing matches the filters. `failed`: nothing to play right now, so ask again. */
      reason: "empty" | "failed";
      /** Where to continue: past the clips that turned out to have no download. */
      cursor: ClipCursor | null;
    };

const MAX_FOLDERS = 50;

/** What one of the two caches below holds at most: a folder can list 1000 clips, and an item's config can be 1 MB. */
const cacheBytes = { max: 32 * 1024 * 1024, of: (value: unknown) => Buffer.byteLength(JSON.stringify(value)) };

/**
 * Folder membership barely changes mid-stream, and the widget now resolves scope
 * on every clip transition — without this the junction table gets queried once
 * per clip for the whole broadcast. Bounded, with a short negative TTL: it was
 * a plain Map that grew with every caller-chosen key.
 */
const folderScopeCache = new TtlCache<string[]>({
  ttlMs: 60_000,
  negativeTtlMs: 10_000,
  maxEntries: 2000,
  bytes: cacheBytes,
});

async function getTwitchClipIdsInFolders(
  ownerUserId: string,
  folderIds: string[]
): Promise<string[]> {
  if (folderIds.length > MAX_FOLDERS || !folderIds.every(isUuid)) return [];
  const cacheKey = `${ownerUserId}:${[...new Set(folderIds)].sort().join(",")}`;
  const cached = folderScopeCache.get(cacheKey);
  if (cached !== undefined) return cached ?? [];

  const { data, error } = await getClipFolderJunctions(
    supabaseAdmin,
    ownerUserId,
    folderIds
  );

  if (error) throw error;

  const junctionRows = (data ?? []) as { clip_id: string }[];

  const ids = [...new Set(junctionRows.map((r) => r.clip_id).filter(Boolean))];
  folderScopeCache.set(cacheKey, ids.length ? ids : null);

  return ids;
}

function toDisplayClip(row: RotationClipRow): OverlayClipForDisplay {
  return {
    id: row.id,
    twitchClipId: row.twitch_clip_id,
    broadcasterId: row.broadcaster_id,
    title: row.title,
    creator_name: row.creator_name,
    game_name: row.game_name,
    created_at_twitch: row.created_at_twitch,
    view_count: row.view_count,
    duration: row.duration,
  };
}

// Clips Twitch refused a download URL for (deleted, or never downloadable),
// remembered per server process so every rotation doesn't pick the same dead
// clip again, burn a Helix call on it and report it again. Expiry lets a clip
// that was only briefly unavailable come back.
const DEAD_CLIP_TTL_MS = 6 * 60 * 60 * 1000;
const deadClips = new Map<string, number>();

function isKnownDeadClip(twitchClipId: string): boolean {
  const expiresAt = deadClips.get(twitchClipId);
  if (expiresAt === undefined) return false;
  if (expiresAt > Date.now()) return true;
  deadClips.delete(twitchClipId);
  return false;
}

/**
 * The overlay asks once per clip transition. The scene and item behind a
 * (token, item) pair change rarely, so a short cache saves two lookups per
 * clip; a config saved in the editor applies within CREDENTIAL_TTL_MS.
 */
const CREDENTIAL_TTL_MS = 30_000;
const clipsItems = new TtlCache<AuthorizedOverlayItem>({
  ttlMs: CREDENTIAL_TTL_MS,
  negativeTtlMs: 10_000,
  maxEntries: 2000,
  bytes: cacheBytes,
});

/**
 * Calls per scene owner per minute, across all their scenes and items. A
 * widget asks once per clip transition (a few times a minute, plus a burst of
 * three while the player ring fills), and each answer can cost a Helix call on
 * the shared app token, so a caller looping on this mustn't get to spend it
 * freely. Per process, like the other limits in this app.
 */
const CLIPS_PER_OWNER_LIMIT = 30;
const isOwnerRateLimited = createWindowLimit({ limit: CLIPS_PER_OWNER_LIMIT, windowMs: 60_000, maxEntries: 2000 });

/** The token and item id must be right, or there is nothing to serve. */
const nextOverlayClipInputSchema = z.object({
  subscriberToken: overlayTokenSchema,
  overlayItemId: guidSchema,
  cursor: clipCursorSchema,
  excludeTwitchClipIds: excludedClipIdsSchema,
});

/**
 * One clip, ready to play. The widget keeps three players in a ring — one
 * showing, one buffered, one loading — so this is called once per transition
 * and never blocks what is on screen.
 *
 * Returns the signed proxy URL alongside the row: minting it needs a Twitch
 * Helix call that the caller would otherwise make as a second round trip.
 *
 * Without a clip, `reason` says whether nothing matches the filters or the
 * lookup failed; the widget asks again either way.
 */
export async function getNextOverlayClip(
  subscriberToken: string,
  overlayItemId: string,
  rawCursor: ClipCursor | null,
  rawExcludeTwitchClipIds: string[]
): Promise<NextOverlayClip> {
  const parsed = nextOverlayClipInputSchema.safeParse({
    subscriberToken,
    overlayItemId,
    cursor: rawCursor,
    excludeTwitchClipIds: rawExcludeTwitchClipIds,
  });
  if (!parsed.success) return noClip("failed", null);
  const { cursor, excludeTwitchClipIds } = parsed.data;

  try {
    return await serveNextClip(parsed.data.subscriberToken, parsed.data.overlayItemId, cursor, excludeTwitchClipIds);
  } catch (err) {
    reportError(err, "clips.get-next-overlay-clip");
    return noClip("failed", cursor);
  }
}

function noClip(reason: "empty" | "failed", cursor: ClipCursor | null): NextOverlayClip {
  return { clip: null, reason, cursor };
}

/** Lookups per request. More than one only when a whole lookup held nothing but clips without a download. */
const MAX_LOOKUPS = 3;
/** Download URLs asked of Twitch per request; each can be a Helix call. */
const MAX_DOWNLOAD_ATTEMPTS = 3;

async function serveNextClip(
  subscriberToken: string,
  overlayItemId: string,
  cursor: ClipCursor | null,
  excludeTwitchClipIds: string[]
): Promise<NextOverlayClip> {
  // The tenant and the filters come from the overlay credential, never from
  // the caller (see resolveOverlayItem).
  const item = await clipsItems.fetch(`${subscriberToken}:${overlayItemId}`, () =>
    resolveOverlayItem(subscriberToken, overlayItemId)
  );
  if (!item || item.type !== "clips_widget") return noClip("failed", null);

  const sceneUserId = item.userId;
  if (isOwnerRateLimited(sceneUserId)) return noClip("failed", cursor);
  const config = slimClipsWidgetItemConfig(item.config);
  const c = { ...config, ...activeClipSourceFilters(config) };

  const scope =
    Array.isArray(c.folderIds) &&
    (await resolveClipScope(supabaseAdmin, sceneUserId, c.folderIds, getTwitchClipIdsInFolders));
  if (!scope) return noClip("empty", null);

  let from = cursor;
  // A clip without a download comes back last of all.
  const skipped = [...skipOrder(excludeTwitchClipIds), ...[...deadClips.keys()].filter(isKnownDeadClip)];
  let attempts = 0;

  // Twitch refuses a download URL for clips it has deleted. Step past those,
  // and hand back how far we got, so the next request continues from there.
  for (let lookup = 0; lookup < MAX_LOOKUPS; lookup++) {
    const rows = await fetchNextClips(supabaseAdmin, c, scope, { cursor: from, skipTwitchClipIds: skipped });

    if (rows.length === 0) return noClip("empty", null);

    for (const row of rows) {
      const nextCursor = clipCursorAfter(row, c.sort);

      if (!isKnownDeadClip(row.twitch_clip_id)) {
        if (attempts === MAX_DOWNLOAD_ATTEMPTS) return noClip("failed", from);
        attempts++;
        try {
          const videoUrl = await getClipDownloadUrl(
            row.twitch_clip_id,
            row.broadcaster_id
          );
          return { clip: toDisplayClip(row), videoUrl, cursor: nextCursor };
        } catch (err) {
          reportError(err, "clips.getNextOverlayClip.downloadUrl", { twitch_clip_id: row.twitch_clip_id });
          // A 429 or a Twitch outage says nothing about the clip, and the next
          // clip would hit it too, so this one is asked for again.
          if (!(err instanceof ClipUnavailableError)) return noClip("failed", from);
          deadClips.set(row.twitch_clip_id, Date.now() + DEAD_CLIP_TTL_MS);
        }
      }

      from = nextCursor;
      skipped.push(row.twitch_clip_id);
    }
  }

  return noClip("failed", from);
}
