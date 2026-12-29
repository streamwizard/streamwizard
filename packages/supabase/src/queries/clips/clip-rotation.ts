// Which clip a clips widget plays next, for the live overlay and the editor's
// preview of it: one lookup per transition, so there is no pool of clips to
// keep in memory and a clip that was just synced can come up right away.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { getTwitchUserIdByUserId } from "../users/user";
import { applyClipFilter, CLIP_SORT_COLUMNS, getTimeWindowDates, type ClipFilter } from "./clip-filter";
import { createOverlayPlaylistClipQuery, pickRandomOverlayClip } from "./clips";

type DBClient = SupabaseClient<Database>;

/**
 * Position in a sequential clip rotation: the sort column's value on the clip
 * that just played, plus its id as tiebreak. Keyset rather than offset so
 * clips synced mid-stream slot into place instead of shifting everything
 * after them.
 */
export interface ClipCursor {
  /** The sort `sortValue` belongs to. */
  sort: string;
  sortValue: string | number | null;
  clipId: string;
}

type ClipScope =
  | { kind: "folders"; clipTwitchIds: string[] }
  | { kind: "broadcaster"; userId: string; twitchUserId: string };

export interface RotationClipRow {
  id: string;
  twitch_clip_id: string;
  broadcaster_id: string;
  title: string;
  creator_name: string;
  game_name: string | null;
  created_at_twitch: string;
  view_count: number | null;
  duration: number | null;
}

/**
 * Whose clips to read, or null when there are none.
 *
 * **Tenant scope:** With **no folders**, we require `clips.user_id = userId` (same as your
 * library) plus `broadcaster_id = linked Twitch id`. With **folders**, clip IDs come from
 * `clip_folder_junction` already filtered by `userId`; requiring `clips.user_id` as well often
 * matches zero or one row because junction membership and `clips.user_id` are not always aligned.
 */
export async function resolveClipScope(
  client: DBClient,
  userId: string,
  folderIds: string[],
  clipIdsInFolders: (userId: string, folderIds: string[]) => Promise<string[]>
): Promise<ClipScope | null> {
  if (folderIds.length > 0) {
    const clipTwitchIds = await clipIdsInFolders(userId, folderIds);
    return clipTwitchIds.length > 0 ? { kind: "folders", clipTwitchIds } : null;
  }
  const twitchUserId = await getTwitchUserIdByUserId(client, userId);
  return twitchUserId ? { kind: "broadcaster", userId, twitchUserId } : null;
}

/**
 * PostgREST `or()` values need quoting — timestamps carry `.`, `:` and `+`.
 * Inside the quotes a backslash escapes the next character, so both `\` and
 * `"` are escaped and the value always ends at its own closing quote.
 */
function quoteFilterValue(value: string | number): string {
  return `"${String(value).replace(/[\\"]/g, "\\$&")}"`;
}

/** The place in the rotation right after `row`. */
export function clipCursorAfter(row: RotationClipRow, sort: string): ClipCursor {
  const sortConfig = CLIP_SORT_COLUMNS[sort];
  const sortValue = sortConfig
    ? ((row as unknown as Record<string, string | number | null>)[sortConfig.column] ?? null)
    : null;
  return { sort, sortValue, clipId: row.id };
}

/**
 * The order the random draw comes back to clips it was told to skip: what
 * played before in any order, then the clip that just played.
 */
export function skipOrder(playedTwitchClipIds: string[]): string[] {
  const played = playedTwitchClipIds
    .slice(0, -1)
    .map((id) => ({ id, place: Math.random() }))
    .sort((a, b) => a.place - b.place)
    .map(({ id }) => id);
  return [...played, ...playedTwitchClipIds.slice(-1)];
}

/**
 * Rows read per lookup. One is served; the rest are there to step over clips
 * that have no download without a query for each.
 */
const SEQUENTIAL_BATCH = 10;

/** The next rows after `cursor`, from the top again once the rotation is through. */
async function sequentialClips(
  client: DBClient,
  filter: ClipFilter,
  scope: ClipScope,
  cursor: ClipCursor | null
): Promise<RotationClipRow[]> {
  const sortConfig = CLIP_SORT_COLUMNS[filter.sort];

  const run = async (from: ClipCursor | null) => {
    const filtered = applyClipFilter(createOverlayPlaylistClipQuery(client), filter);
    let query =
      scope.kind === "folders"
        ? filtered.in("twitch_clip_id", scope.clipTwitchIds)
        : filtered.eq("user_id", scope.userId).eq("broadcaster_id", scope.twitchUserId);

    if (from && sortConfig && from.sortValue !== null) {
      const op = sortConfig.ascending ? "gt" : "lt";
      const value = quoteFilterValue(from.sortValue);
      query = query.or(
        `${sortConfig.column}.${op}.${value},and(${sortConfig.column}.eq.${value},id.${op}.${from.clipId})`
      );
    }

    const { data, error } = await query.limit(SEQUENTIAL_BATCH);
    if (error) throw error;
    return (data ?? []) as RotationClipRow[];
  };

  // A null sort value (nullable view_count) has no expressible successor, so it
  // wraps rather than stalling. Only reachable on rows Twitch never gave a
  // view count for, and it self-corrects on the next clip.
  if (cursor && cursor.sortValue !== null) {
    const rows = await run(cursor);
    if (rows.length > 0) return rows;
  }
  // The start, or the end of the rotation: from the top.
  return run(null);
}

async function randomClip(
  client: DBClient,
  filter: ClipFilter,
  scope: ClipScope,
  skipTwitchClipIds: string[]
): Promise<RotationClipRow[]> {
  const { start, end } = getTimeWindowDates(filter.timeWindow, filter.customDateRange);

  const { data, error } = await pickRandomOverlayClip(client, {
    p_user_id: scope.kind === "folders" ? null : scope.userId,
    p_broadcaster_id: scope.kind === "folders" ? null : scope.twitchUserId,
    p_clip_twitch_ids: scope.kind === "folders" ? scope.clipTwitchIds : null,
    p_game_ids: filter.gameIds,
    p_creator_ids: filter.creatorIds,
    p_is_featured_only: filter.isFeaturedOnly,
    p_min_view_count: filter.minViewCount,
    p_start: start ?? null,
    p_end: end ?? null,
    p_exclude_twitch_ids: skipTwitchClipIds,
  });

  if (error) throw error;
  return data ? [data as RotationClipRow] : [];
}

/**
 * The clips to play next, the first one first. Empty when nothing matches.
 * `skipTwitchClipIds` only counts for a random rotation, `cursor` for the others.
 */
export async function fetchNextClips(
  client: DBClient,
  filter: ClipFilter,
  scope: ClipScope,
  { cursor, skipTwitchClipIds }: { cursor: ClipCursor | null; skipTwitchClipIds: string[] }
): Promise<RotationClipRow[]> {
  return filter.sort === "random"
    ? randomClip(client, filter, scope, skipTwitchClipIds)
    : // A place in another sort order means nothing after the streamer changed it.
      sequentialClips(client, filter, scope, cursor?.sort === filter.sort ? cursor : null);
}
