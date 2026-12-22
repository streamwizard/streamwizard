import { reportError } from "@repo/sentry";
import type { TopLink } from "@repo/schemas/cms-stats";
import type { CmsContentStatsInsert } from "@repo/supabase/queries/cms/stats";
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
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<number> | null = null;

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

  /** Counts every post once and resolves to how many. Shares a run that is already going. */
  function run(): Promise<number> {
    inFlight ??= count().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function runAndReport(): Promise<void> {
    try {
      console.log(`[cms-content-stats] counted ${await run()} posts`);
    } catch (error) {
      reportError(error, "cms-content-stats.run");
      return;
    }
    await deps.afterCount().catch((error: unknown) => reportError(error, "cms-content-stats.after-count"));
  }

  function start(): void {
    if (timer) return;
    firstTimer = setTimeout(() => void runAndReport(), FIRST_RUN_DELAY_MS);
    firstTimer.unref?.();
    timer = setInterval(() => void runAndReport(), RUN_INTERVAL_MS);
    timer.unref?.();
  }

  /** A run that is cut off here saves nothing, or everything: no need to wait for it. */
  function stop(): void {
    if (firstTimer) clearTimeout(firstTimer);
    if (timer) clearInterval(timer);
    firstTimer = null;
    timer = null;
  }

  return { run, runAndReport, start, stop };
}
