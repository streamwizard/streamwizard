import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as server from "@repo/supabase/next/server";
import * as analytics from "@repo/supabase/queries/stream/analytics";

// A part of the stream page whose read failed says so. It never shows zero
// viewers or "no previous streams" to someone who has them.

mock.module("server-only", () => ({}));
spyOn(server, "createClient").mockResolvedValue({} as never);
const reads = {
  viewers: spyOn(analytics, "getStreamViewerCounts"),
  events: spyOn(analytics, "getStreamEvents"),
  past: spyOn(analytics, "getPastStreams"),
  feed: spyOn(analytics, "getActivityFeedEvents"),
  video: spyOn(analytics, "getStreamVideoId"),
};
afterAll(() => mock.restore());

const { ActivityFeedSection } = await import("./activity-feed-section");
const { CategoryStatsSection } = await import("./category-stats-section");
const { HourlyStatsSection } = await import("./hourly-stats-section");
const { RecentStreams } = await import("./recent-streams");
const { StatsRow } = await import("./stats-row");
const { ViewerChartSection } = await import("./viewer-chart-section");

const TIMEOUT = new Error("statement timeout");
const STARTED = "2026-12-20T18:00:00Z";
const stream = { streamId: "stream", broadcasterId: "1001" };

beforeEach(() => {
  for (const read of Object.values(reads)) read.mockReset().mockResolvedValue([] as never);
  reads.video.mockResolvedValue(null);
});

test.each([
  ["Your stream stats", reads.viewers, () => StatsRow({ ...stream, startedAt: STARTED, endedAt: null })],
  ["Your viewer chart", reads.viewers, () => ViewerChartSection(stream)],
  ["Your hourly stats", reads.events, () => HourlyStatsSection({ ...stream, streamStartedAt: STARTED })],
  ["Your category stats", reads.events, () => CategoryStatsSection(stream)],
  ["Your activity feed", reads.feed, () => ActivityFeedSection({ ...stream, isLive: false, streamStartedAt: STARTED })],
  ["Your recent streams", reads.past, () => RecentStreams({ broadcasterId: "1001" })],
] as const)("%s say they didn't load", async (name, read, section) => {
  read.mockRejectedValue(TIMEOUT);
  expect(renderToStaticMarkup(await section())).toContain(`${name} didn&#x27;t load`);
});

test("the stats of this stream still show when the one before it can't be read", async () => {
  reads.past.mockRejectedValue(TIMEOUT);
  reads.viewers.mockResolvedValue([{ offset_seconds: 60, viewer_count: 42, game_id: null, game_name: null, title: null }]);
  const html = renderToStaticMarkup(await StatsRow({ ...stream, startedAt: STARTED, endedAt: null }));
  expect(html).toContain("42");
  expect(html).not.toContain("last stream");
});

test("no earlier streams is an answer of its own", async () => {
  expect(renderToStaticMarkup(await RecentStreams({ broadcasterId: "1001" }))).toContain("No previous streams found");
});
