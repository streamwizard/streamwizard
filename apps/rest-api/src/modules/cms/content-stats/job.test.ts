import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { CmsContentStatsInsert } from "@repo/supabase/queries/cms/stats";
import type { ContentStatsApi } from "@/modules/cms/content-stats/client";

let reported: string[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (_error: unknown, context: string) => void reported.push(context),
}));
const { createContentStatsJob } = await import("@/modules/cms/content-stats/job");

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "aaaaaaaa-0000-4000-8000-000000000002";
const NOW = "2026-12-28T04:00:00.000Z";

let saved: CmsContentStatsInsert[][] = [];
let afterCount = async () => {};
const job = (api: Partial<ContentStatsApi>, posts = [A, B]) =>
  createContentStatsJob({
    listPosts: async () => posts,
    api: { reading: async () => [], links: async () => [], ...api },
    save: async (rows) => void saved.push(rows),
    afterCount: () => afterCount(),
    now: () => new Date(NOW),
  });

beforeEach(() => {
  saved = [];
  reported = [];
  afterCount = async () => {};
});

describe("content stats job", () => {
  it("stores the totals of every post, with when they were counted", async () => {
    const count = await job({
      reading: async () => [{ contentId: A, views: 12, readers: 9, finished: 4, readSeconds: 95 }],
      links: async () => [
        { contentId: A, link: { type: "internal", target: "/pricing", clicks: 5 } },
        { contentId: A, link: { type: "external", target: "obsproject.com", clicks: 2 } },
      ],
    }).run();

    expect(count).toBe(2);
    expect(saved).toEqual([
      [
        {
          content_id: A,
          views: 12,
          readers: 9,
          finished: 4,
          read_seconds: 95,
          top_links: [
            { type: "internal", target: "/pricing", clicks: 5 },
            { type: "external", target: "obsproject.com", clicks: 2 },
          ],
          measured_at: NOW,
        },
        // Nobody read it these 30 days: last month's numbers don't stay.
        { content_id: B, views: 0, readers: 0, finished: 0, read_seconds: null, top_links: [], measured_at: NOW },
      ],
    ]);
  });

  it("keeps the old numbers when either question fails", async () => {
    const down = async () => {
      throw new Error("PostHog answered the query with status 503");
    };
    await expect(job({ reading: down }).run()).rejects.toThrow("503");
    await expect(job({ links: down }).run()).rejects.toThrow("503");
    expect(saved).toEqual([]);
  });

  it("does nothing on a site without posts", async () => {
    let asked = 0;
    const reading = async () => {
      asked += 1;
      return [];
    };
    expect(await job({ reading }, []).run()).toBe(0);
    expect([asked, saved]).toEqual([0, []]);
  });

  it("shares a run that is already going", async () => {
    const stats = job({});
    await Promise.all([stats.run(), stats.run()]);
    expect(saved).toHaveLength(1);
  });

  it("looks for old posts after a count that worked, and only then", async () => {
    let looked = 0;
    afterCount = async () => {
      looked += 1;
      throw new Error("queue down");
    };
    await job({ reading: () => Promise.reject(new Error("503")) }).runAndReport();
    expect([looked, saved.length, reported]).toEqual([0, 0, ["cms-content-stats.run"]]);

    await job({}).runAndReport();
    expect([looked, saved.length, reported[1]]).toEqual([1, 1, "cms-content-stats.after-count"]);
  });
});
