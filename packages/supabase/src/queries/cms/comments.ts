import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

type DBClient = SupabaseClient<Database>;

export type CmsComment = Database["public"]["Tables"]["cms_comments"]["Row"];

// Editorial notes on a draft. Service role only: the admin actions decide
// who may read and write, the same way the rest of the CMS works.

export const COMMENT_COLUMNS =
  "id, content_id, section_id, anchor, parent_id, body, created_by, created_at, deleted_at, resolved_at, resolved_by";

/** The 500 newest comments on a post, newest first, plus the comments they reply to. */
export const listCmsComments = withMetrics("cms_comments", "select", async (client: DBClient, contentId: string) =>
  client.rpc("cms_list_comments", { p_content_id: contentId }).select(COMMENT_COLUMNS),
);

export interface NewCmsComment {
  contentId: string;
  sectionId?: string | null;
  anchor?: string | null;
  parentId?: string | null;
  body: string;
  authorId: string;
}

export const insertCmsComment = withMetrics("cms_comments", "insert", async (client: DBClient, input: NewCmsComment) =>
  client
    .from("cms_comments")
    .insert({
      content_id: input.contentId,
      section_id: input.sectionId ?? null,
      anchor: input.anchor ?? null,
      parent_id: input.parentId ?? null,
      body: input.body,
      created_by: input.authorId,
    })
    .select(COMMENT_COLUMNS)
    .single(),
);

/** The comment a reply would hang off: it must exist here and not be a reply itself. */
export const selectCmsCommentParent = withMetrics(
  "cms_comments",
  "select",
  async (client: DBClient, contentId: string, commentId: string) =>
    client
      .from("cms_comments")
      .select("id, parent_id")
      .eq("id", commentId)
      .eq("content_id", contentId)
      .maybeSingle(),
);

/** Resolving hides a thread; unresolving brings it back. Replies follow their parent. */
export const setCmsCommentResolved = withMetrics(
  "cms_comments",
  "update",
  async (client: DBClient, contentId: string, commentId: string, resolvedBy: string | null) =>
    client
      .from("cms_comments")
      .update({
        resolved_at: resolvedBy ? new Date().toISOString() : null,
        resolved_by: resolvedBy,
      })
      .eq("id", commentId)
      .eq("content_id", contentId)
      .is("parent_id", null)
      .select("id")
      .maybeSingle(),
);

/**
 * Deletes a comment for `actorId`. The database decides whether they may: it
 * has to be theirs, or its writer's account has to be gone. Returns "deleted",
 * "emptied" (it had replies, so a placeholder stays), "not_yours" or "gone".
 */
export const deleteCmsComment = withMetrics(
  "cms_comments",
  "delete",
  async (client: DBClient, contentId: string, commentId: string, actorId: string) =>
    client.rpc("cms_delete_comment", { p_content_id: contentId, p_comment_id: commentId, p_actor: actorId }),
);

/** Where the draft stands, and who said so. Returns false when the post is gone. */
export const setCmsReviewState = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, state: string, actorId: string) =>
    client.rpc("cms_set_review_state", { p_content_id: contentId, p_state: state, p_actor: actorId }),
);
