import { reportError } from "@repo/sentry";
import type { TopLink } from "@repo/schemas/cms-stats";
import type { CmsContentStatsInsert } from "@repo/supabase/queries/cms/stats";
import { createIntervalJob } from "@/lib/interval-job";
import type { ContentStatsApi } from "@/modules/cms/content-stats/client";

/**
 * How blog posts, guides and challenges are read, for web-admin: once a day the
 * last 30 days are counted in PostHog and overwrite `cms_content_stats`. The
 * admin only reads that table, so it stays fast and works when PostHog doesn't.
 *
 * Everything is read before anything is written. A run that fails halfway
 * leaves the old numbers, with the time they were counted, in place.
 */
const RUN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 4 * 60 * 1000;

export interface ContentStatsDeps {
  /** Every post that is or was on the site. */
  listPosts: () => Promise<string[]>;
  api: ContentStatsApi;
  save: (rows: CmsContentStatsInsert[]) => Promise<void>;
  /** What needs fresh numbers. Failing here is reported and doesn't undo the count. */
  afterCount: () => Promise<void>;
  now?: () => Date;
}

export function createContentStatsJob(deps: ContentStatsDeps) {
  /** Counts every post once and resolves to how many. */
  async function count(): Promise<number> {
    const posts = await deps.listPosts();
    if (posts.length === 0) return 0;
    const measuredAt = (deps.now?.() ?? new Date()).toISOString();
    const [reading, links] = await Promise.all([deps.api.reading(posts), deps.api.links(posts)]);

    const readingOf = new Map(reading.map((row) => [row.contentId, row]));
    const linksOf = new Map<string, TopLink[]>();
    for (const { contentId, link } of links) linksOf.set(contentId, [...(linksOf.get(contentId) ?? []), link]);

    await deps.save(
      posts.map((id) => {
        // No row: nobody read it these 30 days, so its old numbers are over.
        const row = readingOf.get(id);
        return {
          content_id: id,
          views: row?.views ?? 0,
          readers: row?.readers ?? 0,
          finished: row?.finished ?? 0,
          read_seconds: row?.readSeconds ?? null,
          top_links: linksOf.get(id) ?? [],
          measured_at: measuredAt,
        };
      }),
    );
    return posts.length;
  }

  return createIntervalJob({
    name: "cms-content-stats",
    firstDelayMs: FIRST_RUN_DELAY_MS,
    intervalMs: RUN_INTERVAL_MS,
    pass: count,
    onDone: async (posts) => {
      console.log(`[cms-content-stats] counted ${posts} posts`);
      await deps.afterCount().catch((error: unknown) => reportError(error, "cms-content-stats.after-count"));
    },
    errorContext: "cms-content-stats.run",
  });
}
