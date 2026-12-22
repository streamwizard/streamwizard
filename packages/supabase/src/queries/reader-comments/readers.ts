import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

type DBClient = SupabaseClient<Database>;

// Comments readers leave under a post on the site. The notes admins leave each
// other on a draft are cms_comments (queries/cms/comments.ts).
//
// The database decides who may do what (migration 20261228150000), from the
// session of the client these get. Only the read also takes the service role:
// it then returns what everyone may see.

/** Every post an admin opened the comments of, on the site or not. Service role only. */
export const listPostsWithReaderComments = withMetrics("reader_comment_posts", "select", async (client: DBClient) =>
  client.from("reader_comment_posts").select("content_id"),
);

/** One page of a post's comments, newest first. The result is jsonb: parse it before use. */
export const readReaderComments = withMetrics(
  "reader_comments",
  "select",
  async (client: DBClient, contentId: string, page: number) =>
    client.rpc("read_reader_comments", { p_content_id: contentId, p_page: page }),
);

export interface NewReaderComment {
  /** Made by the browser. Sending the same one again doesn't post it twice. */
  id: string;
  contentId: string;
  body: string;
}

/** Posts a comment as the signed-in reader. Returns what happened to it, "visible" or "waiting" when it is stored. */
export const postReaderComment = withMetrics(
  "reader_comments",
  "insert",
  async (client: DBClient, input: NewReaderComment) =>
    client.rpc("post_reader_comment", { p_id: input.id, p_content_id: input.contentId, p_body: input.body }),
);

/** Deletes one of the signed-in reader's own comments. False when it isn't there or isn't theirs. */
export const deleteOwnReaderComment = withMetrics("reader_comments", "delete", async (client: DBClient, id: string) =>
  client.rpc("delete_own_reader_comment", { p_id: id }),
);

/** Reports someone else's comment as the signed-in reader. Once per person: again changes nothing. */
export const reportReaderComment = withMetrics(
  "reader_comment_reports",
  "insert",
  async (client: DBClient, id: string) => client.rpc("report_reader_comment", { p_id: id }),
);
