import type {
  SocialChannelDayInsert,
  SocialChannelSnapshotInsert,
  SocialPostInsert,
  SocialPostSnapshotInsert,
  SocialTrafficDayInsert,
} from "@repo/supabase/queries/social-stats/social-stats";
import type { YouTubeApi } from "@/modules/social-stats/youtube/client";
import type { AnalyticsReport, YouTubeVideo } from "@/modules/social-stats/youtube/schemas";

/**
 * One YouTube pass: the channel's totals today, every video's lifetime
 * counts today, and activity and traffic sources per day for a window of
 * recent days. YouTube Analytics settles 2 to 3 days late and revises, so
 * the window is re-pulled and overwritten on every pass.
 */

/** Days re-pulled on every pass. */
export const RECENT_DAYS = 28;
/** Days pulled on the first pass, when nothing is stored yet. */
export const BACKFILL_DAYS = 365;

const DAY_METRICS = [
  "views",
  "estimatedMinutesWatched",
  "averageViewDuration",
  "subscribersGained",
  "subscribersLost",
  "likes",
  "comments",
  "shares",
];
const TRAFFIC_METRICS = ["views", "estimatedMinutesWatched"];

export interface YouTubeStore {
  latestDay(channelId: string): Promise<string | null>;
  saveChannelDays(rows: SocialChannelDayInsert[]): Promise<void>;
  saveChannelSnapshot(row: SocialChannelSnapshotInsert): Promise<void>;
  saveTrafficDays(rows: SocialTrafficDayInsert[]): Promise<void>;
  savePosts(posts: SocialPostInsert[], snapshots: SocialPostSnapshotInsert[]): Promise<void>;
}

export interface YouTubeSyncDeps {
  api: YouTubeApi;
  store: YouTubeStore;
  now?: () => Date;
}

export interface YouTubeSyncResult {
  channelId: string;
  days: number;
  trafficRows: number;
  videos: number;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function daysBefore(date: Date, days: number): Date {
  return new Date(date.getTime() - days * 24 * 60 * 60 * 1000);
}

/** "PT1H2M3S" → 3723. Null for anything else (live streams report "P0D"). */
export function parseIsoDuration(value: string | undefined): number | null {
  const match = value?.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return null;
  const [, d = "0", h = "0", m = "0", s = "0"] = match;
  const total = Number(d) * 86400 + Number(h) * 3600 + Number(m) * 60 + Number(s);
  return total > 0 ? total : null;
}

/** Report rows as objects keyed by column name. */
export function reportRows(report: AnalyticsReport): Record<string, string | number>[] {
  const names = report.columnHeaders.map((h) => h.name);
  return report.rows.map((row) => Object.fromEntries(names.map((name, i) => [name, row[i] as string | number])));
}

function int(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function toPostRows(channelId: string, day: string, videos: YouTubeVideo[]) {
  const posts: SocialPostInsert[] = videos.map((v) => ({
    platform: "youtube",
    post_id: v.id,
    channel_id: channelId,
    title: v.snippet.title,
    published_at: v.snippet.publishedAt ?? null,
    duration_seconds: parseIsoDuration(v.contentDetails.duration),
    url: `https://www.youtube.com/watch?v=${v.id}`,
  }));
  const snapshots: SocialPostSnapshotInsert[] = videos.map((v) => ({
    platform: "youtube",
    post_id: v.id,
    day,
    views: v.statistics.viewCount ?? null,
    likes: v.statistics.likeCount ?? null,
    comments: v.statistics.commentCount ?? null,
  }));
  return { posts, snapshots };
}

export async function syncYouTube(deps: YouTubeSyncDeps): Promise<YouTubeSyncResult | null> {
  const now = (deps.now ?? (() => new Date()))();
  const today = isoDay(now);

  const channel = await deps.api.getChannel();
  if (!channel) return null;
  const channelId = channel.id;
  const { statistics } = channel;

  await deps.store.saveChannelSnapshot({
    platform: "youtube",
    channel_id: channelId,
    day: today,
    channel_name: channel.snippet.title,
    followers: statistics.hiddenSubscriberCount ? null : (statistics.subscriberCount ?? null),
    total_views: statistics.viewCount ?? null,
    post_count: statistics.videoCount ?? null,
  });

  const ids = await deps.api.listUploadIds(channel.contentDetails.relatedPlaylists.uploads);
  const videos = await deps.api.getVideos(ids);
  const { posts, snapshots } = toPostRows(channelId, today, videos);
  await deps.store.savePosts(posts, snapshots);

  const latest = await deps.store.latestDay(channelId);
  const window = { startDate: isoDay(daysBefore(now, latest ? RECENT_DAYS : BACKFILL_DAYS)), endDate: today };

  const [dayReport, trafficReport] = await Promise.all([
    deps.api.report({ ...window, metrics: DAY_METRICS, dimensions: ["day"] }),
    deps.api.report({ ...window, metrics: TRAFFIC_METRICS, dimensions: ["day", "insightTrafficSourceType"] }),
  ]);

  const days: SocialChannelDayInsert[] = reportRows(dayReport).map((r) => ({
    platform: "youtube",
    channel_id: channelId,
    day: String(r.day),
    views: int(r.views),
    watch_minutes: int(r.estimatedMinutesWatched),
    avg_view_duration_seconds: int(r.averageViewDuration),
    followers_gained: int(r.subscribersGained),
    followers_lost: int(r.subscribersLost),
    likes: int(r.likes),
    comments: int(r.comments),
    shares: int(r.shares),
  }));
  await deps.store.saveChannelDays(days);

  const traffic: SocialTrafficDayInsert[] = reportRows(trafficReport).map((r) => ({
    platform: "youtube",
    channel_id: channelId,
    day: String(r.day),
    source: String(r.insightTrafficSourceType),
    views: int(r.views) ?? 0,
    watch_minutes: int(r.estimatedMinutesWatched),
  }));
  await deps.store.saveTrafficDays(traffic);

  return { channelId, days: days.length, trafficRows: traffic.length, videos: videos.length };
}
