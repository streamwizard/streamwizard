"use server";

import {
  createOverlayPlaylistClipQuery,
  getClipFolderJunctions,
  pickRandomOverlayClip,
} from "@repo/supabase/queries/clips/clips";
import { CLIP_SORT_COLUMNS, applyClipFilter, getTimeWindowDates } from "@repo/supabase/queries/clips/clip-filter";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import {
  CLIP_SORT_OPTIONS,
  activeClipSourceFilters,
  slimClipsWidgetItemConfig,
  type ClipsWidgetItemConfig,
} from "@repo/ui/overlay";
import { TtlCache } from "@repo/ttl-cache";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { reportError } from "@repo/sentry";
import { ClipUnavailableError, getClipDownloadUrl } from "@/lib/clip-download-url";
import { isUuid, resolveOverlayItem, type AuthorizedOverlayItem } from "@/lib/overlay-item-auth";
import { overlayTokenSchema } from "@/schemas/overlay-token";
import type { ClipCursor } from "@/types/clips";
import { guidSchema, isTwitchClipId } from "@repo/schemas/ids";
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

type ClipScope =
  | { kind: "folders"; clipTwitchIds: string[] }
  | { kind: "broadcaster"; twitchUserId: string }
  | { kind: "empty" };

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

/**
 * **Tenant scope:** With **no folders**, we require `clips.user_id = sceneUserId` (same as your
 * library) plus `broadcaster_id = linked Twitch id`. With **folders**, clip IDs come from
 * `clip_folder_junction` already filtered by `sceneUserId`; requiring `clips.user_id` as well often
 * matches zero or one row because junction membership and `clips.user_id` are not always aligned.
 */
async function resolveClipScope(
  sceneUserId: string,
  config: ClipsWidgetItemConfig
): Promise<ClipScope> {
  if (!Array.isArray(config.folderIds)) return { kind: "empty" };
  if (config.folderIds.length > 0) {
    const clipTwitchIds = await getTwitchClipIdsInFolders(sceneUserId, config.folderIds);
    if (clipTwitchIds.length === 0) return { kind: "empty" };
    return { kind: "folders", clipTwitchIds };
  }

  const twitchUserId = await getTwitchUserIdByUserId(
    supabaseAdmin,
    sceneUserId
  );
  if (!twitchUserId) return { kind: "empty" };
  return { kind: "broadcaster", twitchUserId };
}

/**
 * PostgREST `or()` values need quoting — timestamps carry `.`, `:` and `+`.
 * Inside the quotes a backslash escapes the next character, so both `\` and
 * `"` are escaped and the value always ends at its own closing quote.
 */
function quoteFilterValue(value: string | number): string {
  return `"${String(value).replace(/[\\"]/g, "\\$&")}"`;
}

type ClipRowShape = {
  id: string;
  twitch_clip_id: string;
  broadcaster_id: string;
  title: string;
  creator_name: string;
  game_name: string | null;
  created_at_twitch: string;
  view_count: number | null;
  duration: number | null;
};

function toDisplayClip(row: ClipRowShape): OverlayClipForDisplay {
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

function cursorFor(
  row: ClipRowShape,
  config: ClipsWidgetItemConfig
): ClipCursor {
  const sortConfig = CLIP_SORT_COLUMNS[config.sort];
  const sortValue = sortConfig
    ? ((row as unknown as Record<string, string | number | null>)[
        sortConfig.column
      ] ?? null)
    : null;
  return { sort: config.sort, sortValue, clipId: row.id };
}

/**
 * Rows read per lookup. One is served; the rest are there to step over clips
 * that have no download without a query for each.
 */
const SEQUENTIAL_BATCH = 10;

/** The next rows after `cursor`, from the top again once the rotation is through. Empty when nothing matches. */
async function fetchNextSequentialClips(
  sceneUserId: string,
  config: ClipsWidgetItemConfig,
  scope: Exclude<ClipScope, { kind: "empty" }>,
  cursor: ClipCursor | null
): Promise<ClipRowShape[]> {
  const sortConfig = CLIP_SORT_COLUMNS[config.sort];

  const run = async (from: ClipCursor | null) => {
    const filtered = applyClipFilter(createOverlayPlaylistClipQuery(supabaseAdmin), config);
    let query =
      scope.kind === "folders"
        ? filtered.in("twitch_clip_id", scope.clipTwitchIds)
        : filtered.eq("user_id", sceneUserId).eq("broadcaster_id", scope.twitchUserId);

    if (from && sortConfig && from.sortValue !== null) {
      const op = sortConfig.ascending ? "gt" : "lt";
      const value = quoteFilterValue(from.sortValue);
      query = query.or(
        `${sortConfig.column}.${op}.${value},and(${sortConfig.column}.eq.${value},id.${op}.${from.clipId})`
      );
    }

    return query.limit(SEQUENTIAL_BATCH);
  };

  // A null sort value (nullable view_count) has no expressible successor, so it
  // wraps rather than stalling. Only reachable on rows Twitch never gave a
  // view count for, and it self-corrects on the next clip.
  const useCursor = cursor && cursor.sortValue !== null ? cursor : null;

  const { data, error } = await run(useCursor);
  if (error) throw error;
  if (data?.length) return data as ClipRowShape[];
  if (!useCursor) return [];

  // End of the rotation — start over from the top.
  const { data: wrapped, error: wrapError } = await run(null);
  if (wrapError) throw wrapError;
  return (wrapped ?? []) as ClipRowShape[];
}

async function fetchRandomClip(
  sceneUserId: string,
  config: ClipsWidgetItemConfig,
  scope: Exclude<ClipScope, { kind: "empty" }>,
  excludeTwitchClipIds: string[]
): Promise<ClipRowShape[]> {
  const { start, end } = getTimeWindowDates(
    config.timeWindow,
    config.customDateRange
  );

  const { data, error } = await pickRandomOverlayClip(supabaseAdmin, {
    p_user_id: scope.kind === "folders" ? null : sceneUserId,
    p_broadcaster_id: scope.kind === "folders" ? null : scope.twitchUserId,
    p_clip_twitch_ids: scope.kind === "folders" ? scope.clipTwitchIds : null,
    p_game_ids: config.gameIds,
    p_creator_ids: config.creatorIds,
    p_is_featured_only: config.isFeaturedOnly,
    p_min_view_count: config.minViewCount,
    p_start: start ?? null,
    p_end: end ?? null,
    p_exclude_twitch_ids: excludeTwitchClipIds,
  });

  if (error) throw error;
  const row = data as ClipRowShape | null;
  return row ? [row] : [];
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

const MAX_EXCLUDED = 200;

/**
 * The token and item id must be right, or there is nothing to serve. A bad
 * cursor or exclude list only costs the caller its place: the rotation starts
 * over, and ids that aren't Twitch clip ids are dropped, as before.
 */
const nextOverlayClipInputSchema = z.object({
  subscriberToken: overlayTokenSchema,
  overlayItemId: guidSchema,
  cursor: z
    .object({
      sort: z.enum(CLIP_SORT_OPTIONS),
      sortValue: z.union([z.null(), z.number(), z.string().max(64)]),
      clipId: guidSchema,
    })
    .nullable()
    .catch(null),
  excludeTwitchClipIds: z
    .array(z.unknown())
    .max(MAX_EXCLUDED * 5)
    .catch([])
    .transform((ids) =>
      ids.filter(isTwitchClipId).slice(-MAX_EXCLUDED),
    ),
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

  const scope = await resolveClipScope(sceneUserId, c);
  if (scope.kind === "empty") return noClip("empty", null);

  // A place in another sort order means nothing after the streamer changed it.
  let from = cursor?.sort === c.sort ? cursor : null;
  // The random draw comes back to these in this order: what played before in any
  // order, then the clip that just played, and a clip without a download last.
  const played = excludeTwitchClipIds
    .slice(0, -1)
    .map((id) => ({ id, place: Math.random() }))
    .sort((a, b) => a.place - b.place)
    .map(({ id }) => id);
  const skipped = [...played, ...excludeTwitchClipIds.slice(-1), ...[...deadClips.keys()].filter(isKnownDeadClip)];
  let attempts = 0;

  // Twitch refuses a download URL for clips it has deleted. Step past those,
  // and hand back how far we got, so the next request continues from there.
  for (let lookup = 0; lookup < MAX_LOOKUPS; lookup++) {
    const rows =
      c.sort === "random"
        ? await fetchRandomClip(sceneUserId, c, scope, skipped)
        : await fetchNextSequentialClips(sceneUserId, c, scope, from);

    if (rows.length === 0) return noClip("empty", null);

    for (const row of rows) {
      const nextCursor = cursorFor(row, c);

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
