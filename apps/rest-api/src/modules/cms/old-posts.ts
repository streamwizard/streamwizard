import { contentPath, type ContentType } from "@repo/cms";
import type { PlatformEventPayloads } from "@repo/types/platform-events";

/**
 * Once a month, a message in the log channel with the live posts that people
 * still open but nobody updated for a long time. Runs after every daily count
 * (content-stats/live.ts), because "still get views" is only as good as that
 * count. The database keeps it to one a month (cms_report_old_posts), and a
 * month without such a post has no message.
 */
const OLD_AFTER_DAYS = 180;
/** As many as fit in one Discord message. The rest is counted. */
export const LISTED_POSTS = 10;

type Payload = PlatformEventPayloads["content.outdated"];

export interface OldPost {
  id: string;
  type: ContentType;
  slug: string;
  title: string;
  /** The last update that wasn't marked as a small fix. */
  updatedAt: string;
  /** In the last 30 days. */
  views: number;
}

export interface OldPostsDeps {
  /** Live posts with at least one view, last updated before this moment. */
  find: (updatedBefore: string) => Promise<OldPost[]>;
  /** False when this month already had its message. */
  send: (payload: Payload) => Promise<boolean>;
  /** web-streamwizard's origin, for the links. */
  siteUrl?: string;
  now?: () => number;
}

/** Resolves to the number of old posts it told about, 0 when there was nothing to send. */
export async function reportOldPosts({ find, send, siteUrl, now = Date.now }: OldPostsDeps): Promise<number> {
  const posts = await find(new Date(now() - OLD_AFTER_DAYS * 24 * 60 * 60 * 1000).toISOString());
  if (posts.length === 0) return 0;
  const sent = await send({
    days: OLD_AFTER_DAYS,
    total: posts.length,
    posts: [...posts]
      .sort((a, b) => b.views - a.views)
      .slice(0, LISTED_POSTS)
      .map((post) => ({
        content_id: post.id,
        content_type: post.type,
        title: post.title,
        url: siteUrl ? new URL(contentPath(post.type, post.slug), siteUrl).toString() : null,
        updated_at: post.updatedAt,
        views: post.views,
      })),
  });
  return sent ? posts.length : 0;
}
