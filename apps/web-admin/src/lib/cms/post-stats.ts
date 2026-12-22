import { topLinksSchema, type TopLink } from "@repo/schemas/cms-stats";

// How a post is read: the numbers rest-api stores once a day, in the words the
// admin shows. Pure.

interface StatsRow {
  views: number;
  readers: number;
  finished: number;
  read_seconds: number | null;
  top_links: unknown;
  measured_at: string;
}

export interface PostStats {
  views: number;
  /** One person counts once a day. */
  readers: number;
  /** Readers who got to 75% of the text or further. */
  finished: number;
  readSeconds: number | null;
  topLinks: TopLink[];
  counted: Counted;
}

/** When the numbers were counted. `late`: a daily count has failed since. */
export interface Counted {
  at: string;
  late: boolean;
}

/** Two days: one count that is a bit later than the one before isn't a missed one. */
const LATE_MS = 48 * 60 * 60 * 1000;

export function countedAt(measuredAt: string, now = Date.now()): Counted {
  return { at: measuredAt, late: now - Date.parse(measuredAt) > LATE_MS };
}

/** Null until the post was counted once. */
export function postStats(row: StatsRow | null, now?: number): PostStats | null {
  if (!row) return null;
  const links = topLinksSchema.safeParse(row.top_links);
  return {
    views: row.views,
    readers: row.readers,
    finished: row.finished,
    readSeconds: row.read_seconds,
    topLinks: links.success ? links.data : [],
    counted: countedAt(row.measured_at, now),
  };
}

/** "31%", or null when nobody opened the post. */
export function finishShare({ readers, finished }: Pick<PostStats, "readers" | "finished">): string | null {
  return readers > 0 ? `${Math.round((finished / readers) * 100)}%` : null;
}

/** "45 sec", "2 min", "2 min 5 sec" */
export function readingTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return [minutes > 0 && `${minutes} min`, (rest > 0 || minutes === 0) && `${rest} sec`].filter(Boolean).join(" ");
}

/** The last count among the posts on a page of the list. Null when none was ever counted. */
export function lastCounted(rows: { stats: { measured_at: string } | null }[], now?: number): Counted | null {
  const times = rows.flatMap((row) => (row.stats ? [row.stats.measured_at] : [])).sort();
  const last = times.at(-1);
  return last ? countedAt(last, now) : null;
}
