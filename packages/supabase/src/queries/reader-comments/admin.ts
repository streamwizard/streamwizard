import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

type DBClient = SupabaseClient<Database>;
type Functions = Database["public"]["Functions"];

// What an admin does with reader comments. Service role only: the caller checks
// that the person behind it is an admin. The rules are in migrations
// 20261228160000 and 20270211100000.

// gen-types marks every column a table function returns as set. A commenter
// without a Twitch link has no name, and a post that isn't live or has its
// comments closed has no live_slug.
type WithNullable<Row, Key extends keyof Row> = Omit<Row, Key> & { [K in Key]: Row[K] | null };

export type ReaderCommentForReview = WithNullable<
  Functions["list_reader_comments_for_review"]["Returns"][number],
  "name" | "live_slug"
>;
export type BlockedReader = WithNullable<Functions["list_blocked_readers"]["Returns"][number], "name">;

/** Rows on one page of the two lists below. They return one more when there is a next page. */
export const REVIEW_PAGE_SIZE = 25;

export const listReaderCommentsForReview = withMetrics(
  "reader_comments",
  "select",
  async (client: DBClient, view: string, page: number) =>
    client
      .rpc("list_reader_comments_for_review", { p_view: view, p_page: page })
      .overrideTypes<ReaderCommentForReview[], { merge: false }>(),
);

export const listBlockedReaders = withMetrics("reader_commenters", "select", async (client: DBClient, page: number) =>
  client.rpc("list_blocked_readers", { p_page: page }).overrideTypes<BlockedReader[], { merge: false }>(),
);

/** How many comments wait for approval, and how many showing ones have an open report. */
export const countReaderCommentsToReview = withMetrics("reader_comments", "select", async (client: DBClient) =>
  client.rpc("count_reader_comments_to_review").single(),
);

export interface ReaderCommentDecision {
  id: string;
  action: "approve" | "hide" | "delete";
  /** The status the admin was looking at. Another one by now: "changed", and nothing happens. */
  expected: string;
  /**
   * When the comment the admin was looking at was posted: `posted_at` exactly as the review list returned it.
   * Another comment under this id by now: "gone", and nothing happens.
   */
  postedAt: string;
  actorId: string;
}

export const moderateReaderComment = withMetrics(
  "reader_comments",
  "update",
  async (client: DBClient, input: ReaderCommentDecision) =>
    client.rpc("moderate_reader_comment", {
      p_id: input.id,
      p_action: input.action,
      p_expected: input.expected,
      p_posted_at: input.postedAt,
      p_actor: input.actorId,
    }),
);

/** Blocks someone from commenting and reporting, or lifts it. */
export const setReaderBlocked = withMetrics(
  "reader_commenters",
  "update",
  async (client: DBClient, userId: string, blocked: boolean, actorId: string) =>
    client.rpc("set_reader_blocked", { p_user_id: userId, p_blocked: blocked, p_actor: actorId }),
);

/** Whether an admin opened the comments of this post. */
export const areReaderCommentsOpen = withMetrics(
  "reader_comment_posts",
  "select",
  async (client: DBClient, contentId: string) =>
    client.from("reader_comment_posts").select("content_id").eq("content_id", contentId).maybeSingle(),
);

/** Opens or closes the comments under a post. Closing keeps the comments there are. */
export const setReaderCommentsOpen = withMetrics(
  "reader_comment_posts",
  "upsert",
  async (client: DBClient, contentId: string, open: boolean, actorId: string) =>
    client.rpc("set_reader_comments_open", { p_content_id: contentId, p_open: open, p_actor: actorId }),
);
