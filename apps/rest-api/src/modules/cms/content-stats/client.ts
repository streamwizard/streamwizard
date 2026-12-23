import { isGuid } from "@repo/schemas/ids";
import { createPostHogApi, type PostHogApiConfig } from "@/lib/posthog-api";
import type { Env } from "@/schemas/env";
import {
  linkRowSchema,
  readingRowSchema,
  type LinkRow,
  type ReadingRow,
} from "@/modules/cms/content-stats/schemas";

/**
 * Asks PostHog how posts were read in the last 30 days: totals per post, never
 * a row about one reader. The events are the ones the public pages send
 * (`content_*` in the @repo/posthog event map).
 */

export const LINKS_PER_POST = 5;
/** PostHog cuts a query without a LIMIT off at 100 rows. */
const MAX_ROWS = 10_000;

type StatsEnv = Pick<Env, "POSTHOG_API_HOST" | "POSTHOG_PROJECT_ID" | "POSTHOG_READ_API_KEY">;

/** Null while the project or the key to read it with (scope query:read) isn't set. */
export function postHogReadConfig(env: StatsEnv): PostHogApiConfig | null {
  if (!env.POSTHOG_PROJECT_ID || !env.POSTHOG_READ_API_KEY) return null;
  return { host: env.POSTHOG_API_HOST, projectId: env.POSTHOG_PROJECT_ID, apiKey: env.POSTHOG_READ_API_KEY };
}

export interface ContentStatsApi {
  reading(contentIds: string[]): Promise<ReadingRow[]>;
  links(contentIds: string[]): Promise<LinkRow[]>;
}

/** Only ids go into the query text, and only when they look like one. */
function idList(contentIds: string[]): string {
  return contentIds
    .filter(isGuid)
    .map((id) => `'${id}'`)
    .join(", ");
}

/**
 * One row per reader per day first, then per post. "Per day" because a visitor
 * who declined cookies gets a new id every day; this way everybody counts the
 * same. A view can send its reading time in parts, so those are added up.
 *
 * Without cookies the reading time, sent while the page closes, sometimes gets
 * another id than the view. So it counts on its own, and only views make a reader.
 */
export function readingQuery(contentIds: string[]): string {
  return `
SELECT
  content_id,
  sum(day_views) AS views,
  countIf(day_views > 0) AS readers,
  countIf(day_views > 0 AND depth >= 75) AS finished,
  if(countIf(seconds > 0) > 0, toInt(round(medianIf(seconds, seconds > 0))), NULL) AS read_seconds
FROM (
  SELECT
    properties.content_id AS content_id,
    person_id,
    toDate(timestamp) AS day,
    countIf(event = 'content_viewed') AS day_views,
    maxIf(toFloat(properties.depth), event = 'content_read_depth_reached') AS depth,
    sumIf(toFloat(properties.active_seconds), event = 'content_read_time') AS seconds
  FROM events
  WHERE event IN ('content_viewed', 'content_read_depth_reached', 'content_read_time')
    AND timestamp >= toStartOfDay(now() - INTERVAL 30 DAY)
    AND properties.content_id IN (${idList(contentIds)})
  GROUP BY content_id, person_id, day
)
GROUP BY content_id
HAVING views > 0
LIMIT ${MAX_ROWS}`.trim();
}

export function linksQuery(contentIds: string[]): string {
  return `
SELECT
  properties.content_id AS content_id,
  properties.link_type AS link_type,
  properties.target AS target,
  count() AS clicks
FROM events
WHERE event = 'content_link_clicked'
  AND timestamp >= toStartOfDay(now() - INTERVAL 30 DAY)
  AND properties.content_id IN (${idList(contentIds)})
  AND properties.link_type IN ('internal', 'external')
  AND notEmpty(properties.target)
GROUP BY content_id, link_type, target
ORDER BY clicks DESC, target ASC
LIMIT ${LINKS_PER_POST} BY content_id
LIMIT ${MAX_ROWS}`.trim();
}

export function createContentStatsApi(config: PostHogApiConfig, fetchFn: typeof fetch = fetch): ContentStatsApi {
  const { query } = createPostHogApi(config, fetchFn);

  return {
    // An empty list has no valid query, and no answer either.
    reading: async (ids) => (ids.length ? query("cms_content_reading", readingQuery(ids), readingRowSchema) : []),
    links: async (ids) => (ids.length ? query("cms_content_links", linksQuery(ids), linkRowSchema) : []),
  };
}
