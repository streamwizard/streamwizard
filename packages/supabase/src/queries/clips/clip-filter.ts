/**
 * The filters and sort order of a clips widget. The live widget and the
 * editor's preview both read clips through these, so they show the same ones.
 */
export interface ClipFilter {
  gameIds: string[];
  creatorIds: string[];
  isFeaturedOnly: boolean;
  minViewCount: number;
  timeWindow: string;
  customDateRange?: { start?: string; end?: string };
  sort: string;
}

/** The date inputs give a day without a time; the end counts that whole day (UTC). */
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const endOfRange = (end: string) => new Date(DAY_ONLY.test(end) ? `${end}T23:59:59.999Z` : end).toISOString();

const WINDOW_DAYS: Record<string, number> = { last7d: 7, last30d: 30, last90d: 90, last365d: 365 };

export function getTimeWindowDates(
  timeWindow: string,
  customRange?: ClipFilter["customDateRange"],
): { start?: string; end?: string } {
  if (timeWindow === "custom" && customRange) {
    return {
      start: customRange.start ? new Date(customRange.start).toISOString() : undefined,
      end: customRange.end ? endOfRange(customRange.end) : undefined,
    };
  }

  const days = WINDOW_DAYS[timeWindow];
  if (!days) return {};
  return { start: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString() };
}

/**
 * Sort column per non-random option, with `id` as the tiebreak. Exported because
 * the widget pages through clips one at a time with a keyset cursor and has to
 * build the "row after this one" predicate from the same column and direction.
 */
export const CLIP_SORT_COLUMNS: Record<string, { column: string; ascending: boolean }> = {
  newest: { column: "created_at_twitch", ascending: false },
  oldest: { column: "created_at_twitch", ascending: true },
  most_viewed: { column: "view_count", ascending: false },
  least_viewed: { column: "view_count", ascending: true },
};

/** The part of a Supabase query builder used here; each call returns the same builder type. */
interface FilterableQuery {
  eq(column: string, value: unknown): this;
  gte(column: string, value: unknown): this;
  lte(column: string, value: unknown): this;
  in(column: string, values: readonly unknown[]): this;
  order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): this;
}

/**
 * Adds the filters and the sort to a query on `clips`. Random adds no sort: the
 * live widget lets the database pick the row, the preview shuffles. The caller
 * adds whose clips to read, and the `.limit()`.
 */
export function applyClipFilter<T>(query: T, filter: ClipFilter): T {
  let result = query as FilterableQuery;

  if (filter.gameIds.length > 0) result = result.in("game_id", filter.gameIds);
  if (filter.creatorIds.length > 0) result = result.in("creator_id", filter.creatorIds);
  if (filter.isFeaturedOnly) result = result.eq("is_featured", true);
  if (filter.minViewCount > 0) result = result.gte("view_count", filter.minViewCount);

  const { start, end } = getTimeWindowDates(filter.timeWindow, filter.customDateRange);
  if (start) result = result.gte("created_at_twitch", start);
  if (end) result = result.lte("created_at_twitch", end);

  const sort = CLIP_SORT_COLUMNS[filter.sort];
  if (sort) {
    // `nullsFirst: false` in both directions so a nullable column (view_count)
    // orders the same way ascending and descending — otherwise Postgres puts
    // NULLs first on DESC and the keyset cursor walks off the end immediately.
    result = result
      .order(sort.column, { ascending: sort.ascending, nullsFirst: false })
      .order("id", { ascending: sort.ascending });
  }

  return result as T;
}
