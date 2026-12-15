import type { z } from "zod";
import {
  analyticsReportSchema,
  channelListSchema,
  playlistItemsSchema,
  tokenErrorSchema,
  tokenResponseSchema,
  videoListSchema,
  type AnalyticsReport,
  type YouTubeChannel,
  type YouTubeVideo,
} from "@/modules/social-stats/youtube/schemas";

/**
 * A small read-only client for StreamWizard's own YouTube channel: the Data
 * API for totals and videos, the Analytics API for activity per day. It
 * signs in with a long-lived OAuth refresh token for the account that owns
 * the channel (scopes youtube.readonly and yt-analytics.readonly).
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DATA_API = "https://www.googleapis.com/youtube/v3";
const ANALYTICS_API = "https://youtubeanalytics.googleapis.com/v2/reports";

const REQUEST_TIMEOUT_MS = 20_000;
/** Data API pages hold at most 50 items. */
const PAGE_SIZE = 50;
/** 20 pages of uploads is 1000 videos, far past what the channel has. */
const MAX_UPLOAD_PAGES = 20;

export interface YouTubeCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface AnalyticsQuery {
  startDate: string;
  endDate: string;
  metrics: string[];
  dimensions: string[];
}

export interface YouTubeApi {
  getChannel(): Promise<YouTubeChannel | null>;
  listUploadIds(uploadsPlaylistId: string): Promise<string[]>;
  getVideos(ids: string[]): Promise<YouTubeVideo[]>;
  report(query: AnalyticsQuery): Promise<AnalyticsReport>;
}

/** Google said the refresh token is no good (revoked, expired or for another client). */
export class YouTubeAuthError extends Error {
  constructor(reason: string) {
    super(`YouTube sign-in was refused (${reason}). Create a new refresh token and update YOUTUBE_REFRESH_TOKEN.`);
    this.name = "YouTubeAuthError";
  }
}

/** A Google API answered with an error status. The body is not kept: it can echo the request. */
export class YouTubeApiError extends Error {
  constructor(
    readonly endpoint: string,
    readonly status: number,
  ) {
    super(`YouTube ${endpoint} answered ${status}`);
    this.name = "YouTubeApiError";
  }
}

export function createYouTubeApi(credentials: YouTubeCredentials, fetchFn: typeof fetch = fetch): YouTubeApi {
  /** One access token per client. Tokens live an hour, so build a new client for every sync pass. */
  let accessToken: Promise<string> | null = null;

  async function requestAccessToken(): Promise<string> {
    const res = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
        grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const parsed = tokenErrorSchema.safeParse(body);
      if (parsed.success && (parsed.data.error === "invalid_grant" || parsed.data.error === "invalid_client")) {
        throw new YouTubeAuthError(parsed.data.error);
      }
      throw new YouTubeApiError("token", res.status);
    }
    return tokenResponseSchema.parse(body).access_token;
  }

  function token(): Promise<string> {
    accessToken ??= requestAccessToken().catch((error: unknown) => {
      accessToken = null;
      throw error;
    });
    return accessToken;
  }

  async function get<T extends z.ZodType>(endpoint: string, url: string, schema: T): Promise<z.infer<T>> {
    const res = await fetchFn(url, {
      headers: { Authorization: `Bearer ${await token()}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new YouTubeApiError(endpoint, res.status);
    return schema.parse(await res.json());
  }

  return {
    async getChannel() {
      const params = new URLSearchParams({ part: "snippet,statistics,contentDetails", mine: "true" });
      const data = await get("channels", `${DATA_API}/channels?${params}`, channelListSchema);
      return data.items[0] ?? null;
    },

    async listUploadIds(uploadsPlaylistId) {
      const ids: string[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_UPLOAD_PAGES; page++) {
        const params = new URLSearchParams({ part: "contentDetails", playlistId: uploadsPlaylistId, maxResults: String(PAGE_SIZE) });
        if (pageToken) params.set("pageToken", pageToken);
        const data = await get("playlistItems", `${DATA_API}/playlistItems?${params}`, playlistItemsSchema);
        ids.push(...data.items.map((item) => item.contentDetails.videoId));
        pageToken = data.nextPageToken;
        if (!pageToken) break;
      }
      return ids;
    },

    async getVideos(ids) {
      const videos: YouTubeVideo[] = [];
      for (let i = 0; i < ids.length; i += PAGE_SIZE) {
        const params = new URLSearchParams({ part: "snippet,statistics,contentDetails", id: ids.slice(i, i + PAGE_SIZE).join(",") });
        const data = await get("videos", `${DATA_API}/videos?${params}`, videoListSchema);
        videos.push(...data.items);
      }
      return videos;
    },

    report(query) {
      const params = new URLSearchParams({
        ids: "channel==MINE",
        startDate: query.startDate,
        endDate: query.endDate,
        metrics: query.metrics.join(","),
        dimensions: query.dimensions.join(","),
        sort: "day",
      });
      return get("reports", `${ANALYTICS_API}?${params}`, analyticsReportSchema);
    },
  };
}
