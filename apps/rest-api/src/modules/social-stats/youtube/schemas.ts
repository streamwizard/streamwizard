import { z } from "zod";

// The fields we use from Google's responses. Everything else is dropped.
// The Data API sends counts as strings; they become numbers here.

const count = z.coerce.number().int().nonnegative();

export const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
});

export const tokenErrorSchema = z.object({
  error: z.string(),
});

export const channelListSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        snippet: z.object({ title: z.string() }),
        statistics: z.object({
          viewCount: count.optional(),
          subscriberCount: count.optional(),
          hiddenSubscriberCount: z.boolean().optional(),
          videoCount: count.optional(),
        }),
        contentDetails: z.object({
          relatedPlaylists: z.object({ uploads: z.string().min(1) }),
        }),
      }),
    )
    .default([]),
});
export type YouTubeChannel = z.infer<typeof channelListSchema>["items"][number];

export const playlistItemsSchema = z.object({
  nextPageToken: z.string().optional(),
  items: z.array(z.object({ contentDetails: z.object({ videoId: z.string().min(1) }) })).default([]),
});

export const videoListSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        snippet: z.object({ title: z.string(), publishedAt: z.iso.datetime({ offset: true }).optional() }),
        statistics: z
          .object({ viewCount: count.optional(), likeCount: count.optional(), commentCount: count.optional() })
          .default({}),
        contentDetails: z.object({ duration: z.string().optional() }).default({}),
      }),
    )
    .default([]),
});
export type YouTubeVideo = z.infer<typeof videoListSchema>["items"][number];

/** A YouTube Analytics report: named columns, rows of strings and numbers. */
export const analyticsReportSchema = z.object({
  columnHeaders: z.array(z.object({ name: z.string() })),
  rows: z.array(z.array(z.union([z.string(), z.number()]))).default([]),
});
export type AnalyticsReport = z.infer<typeof analyticsReportSchema>;
