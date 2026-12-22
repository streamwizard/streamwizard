import { beforeEach, describe, expect, it } from "bun:test";
import type { CmsContentStatsInsert } from "@repo/supabase/queries/cms/stats";
import type { ContentStatsApi } from "@/modules/cms/content-stats/client";
import { createContentStatsJob } from "@/modules/cms/content-stats/job";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "aaaaaaaa-0000-4000-8000-000000000002";
const NOW = "2026-12-28T04:00:00.000Z";

let saved: CmsContentStatsInsert[][] = [];
const job = (api: Partial<ContentStatsApi>, posts = [A, B]) =>
  createContentStatsJob({
    listPosts: async () => posts,
    api: { reading: async () => [], links: async () => [], ...api },
    save: async (rows) => void saved.push(rows),
    now: () => new Date(NOW),
  });

beforeEach(() => {
  saved = [];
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
});
