import { describe, expect, it } from "bun:test";
import type { AnalyticsQuery, YouTubeApi } from "@/modules/social-stats/youtube/client";
import type { AnalyticsReport } from "@/modules/social-stats/youtube/schemas";
import { BACKFILL_DAYS, parseIsoDuration, RECENT_DAYS, syncYouTube, type YouTubeStore } from "@/modules/social-stats/youtube/sync";

const NOW = new Date("2026-12-15T10:00:00.000Z");

const DAY_REPORT: AnalyticsReport = {
  columnHeaders: ["day", "views", "estimatedMinutesWatched", "averageViewDuration", "subscribersGained", "subscribersLost", "likes", "comments", "shares"].map((name) => ({ name })),
  rows: [
    ["2026-12-12", 120, 340, 95.6, 4, 1, 10, 2, 1],
    ["2026-12-13", 80, 200, 88, 2, 0, 5, 0, 0],
  ],
};
const TRAFFIC_REPORT: AnalyticsReport = {
  columnHeaders: [{ name: "day" }, { name: "insightTrafficSourceType" }, { name: "views" }, { name: "estimatedMinutesWatched" }],
  rows: [["2026-12-12", "YT_SEARCH", 70, 200], ["2026-12-12", "SHORTS", 50, 140]],
};

function harness(opts: { latestDay?: string | null; channel?: boolean; hiddenSubscribers?: boolean } = {}) {
  const queries: AnalyticsQuery[] = [];
  const saved: Record<string, unknown[]> = { days: [], snapshot: [], traffic: [], posts: [], postSnapshots: [] };
  const api: YouTubeApi = {
    getChannel: async () =>
      opts.channel === false
        ? null
        : {
            id: "UCsw",
            snippet: { title: "StreamWizard" },
            statistics: { viewCount: 5000, subscriberCount: 321, hiddenSubscriberCount: opts.hiddenSubscribers ?? false, videoCount: 2 },
            contentDetails: { relatedPlaylists: { uploads: "UUsw" } },
          },
    listUploadIds: async (playlist) => (playlist === "UUsw" ? ["v1", "v2"] : []),
    getVideos: async (ids) =>
      ids.map((id) => ({
        id,
        snippet: { title: `Video ${id}`, publishedAt: "2026-12-01T12:00:00Z" },
        statistics: id === "v1" ? { viewCount: 900, likeCount: 40, commentCount: 3 } : {},
        contentDetails: { duration: id === "v1" ? "PT4M13S" : "P0D" },
      })),
    report: async (query) => {
      queries.push(query);
      return query.dimensions.includes("insightTrafficSourceType") ? TRAFFIC_REPORT : DAY_REPORT;
    },
  };
  const store: YouTubeStore = {
    latestDay: async () => opts.latestDay ?? null,
    saveChannelDays: async (rows) => void saved.days!.push(...rows),
    saveChannelSnapshot: async (row) => void saved.snapshot!.push(row),
    saveTrafficDays: async (rows) => void saved.traffic!.push(...rows),
    savePosts: async (posts, snapshots) => {
      saved.posts!.push(...posts);
      saved.postSnapshots!.push(...snapshots);
    },
  };
  return { queries, saved, run: () => syncYouTube({ api, store, now: () => NOW }) };
}

describe("syncYouTube", () => {
  it("saves today's totals, every video and the analytics days", async () => {
    const h = harness({ latestDay: "2026-12-14" });
    const result = await h.run();

    expect(result).toEqual({ channelId: "UCsw", days: 2, trafficRows: 2, videos: 2 });
    expect(h.saved.snapshot).toEqual([
      { platform: "youtube", channel_id: "UCsw", day: "2026-12-15", channel_name: "StreamWizard", followers: 321, total_views: 5000, post_count: 2 },
    ]);
    expect(h.saved.posts![0]).toMatchObject({ post_id: "v1", duration_seconds: 253, url: "https://www.youtube.com/watch?v=v1" });
    expect(h.saved.postSnapshots).toEqual([
      { platform: "youtube", post_id: "v1", day: "2026-12-15", views: 900, likes: 40, comments: 3 },
      { platform: "youtube", post_id: "v2", day: "2026-12-15", views: null, likes: null, comments: null },
    ]);
    expect(h.saved.days![0]).toEqual({
      platform: "youtube", channel_id: "UCsw", day: "2026-12-12", views: 120, watch_minutes: 340,
      avg_view_duration_seconds: 96, followers_gained: 4, followers_lost: 1, likes: 10, comments: 2, shares: 1,
    });
    expect(h.saved.traffic![1]).toMatchObject({ day: "2026-12-12", source: "SHORTS", views: 50, watch_minutes: 140 });
  });

  it("re-pulls the recent window once days are stored", async () => {
    const h = harness({ latestDay: "2026-12-14" });
    await h.run();
    const expectedStart = new Date(NOW.getTime() - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
    expect(h.queries.map((q) => [q.startDate, q.endDate])).toEqual([[expectedStart, "2026-12-15"], [expectedStart, "2026-12-15"]]);
  });

  it("backfills a year on the first pass", async () => {
    const h = harness({ latestDay: null });
    await h.run();
    const expectedStart = new Date(NOW.getTime() - BACKFILL_DAYS * 86_400_000).toISOString().slice(0, 10);
    expect(h.queries[0]!.startDate).toBe(expectedStart);
  });

  it("stores no subscriber count when the channel hides it", async () => {
    const h = harness({ hiddenSubscribers: true });
    await h.run();
    expect(h.saved.snapshot![0]).toMatchObject({ followers: null });
  });

  it("saves nothing when the account has no channel", async () => {
    const h = harness({ channel: false });
    expect(await h.run()).toBeNull();
    expect(Object.values(h.saved).every((rows) => rows.length === 0)).toBe(true);
  });
});

describe("parseIsoDuration", () => {
  it("reads hours, minutes and seconds", () => {
    expect(parseIsoDuration("PT1H2M3S")).toBe(3723);
    expect(parseIsoDuration("PT45S")).toBe(45);
    expect(parseIsoDuration("P1DT1S")).toBe(86401);
  });
  it("gives null for live streams and junk", () => {
    expect(parseIsoDuration("P0D")).toBeNull();
    expect(parseIsoDuration("10 minutes")).toBeNull();
    expect(parseIsoDuration(undefined)).toBeNull();
  });
});
