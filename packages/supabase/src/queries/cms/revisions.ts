import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";
import type { SaveCmsDraftInput } from "./content";

/** The versions a post keeps: reading them, restoring one, and keeping both sides of a conflict. Service-role client only. */

type DBClient = SupabaseClient<Database>;

/** One side of a conflict: a whole draft that isn't the one the post has. */
export type KeepCmsDraftInput = Omit<SaveCmsDraftInput, "expected" | "revision"> & {
  /** The version of the draft it was compared with. Null: whatever is there now. */
  contentVersion: number | null;
};

/** Puts the draft as it is and this other one in the history, as versions of kind "conflict". Changes nothing else. */
export const keepBothCmsDrafts = withMetrics(
  "cms_revisions",
  "insert",
  async (client: DBClient, input: KeepCmsDraftInput) =>
    client.rpc("cms_keep_both", {
      p_content_id: input.contentId,
      p_actor: input.actorId,
      // Null skips the check. The generated type says number: the argument has no default.
      p_expected_content_version: input.contentVersion as number,
      p_fields: input.fields,
      p_sections: input.sections ?? undefined,
      p_author_ids: input.authorIds ?? undefined,
      p_category_ids: input.categoryIds ?? undefined,
      p_tag_ids: input.tagIds ?? undefined,
      p_related_ids: input.relatedIds ?? undefined,
    }),
);

/**
 * Restores a version into the draft: the content, and of its settings only the
 * columns named in `settings`. Returns { lock_version, updated_at, left_out, slug_taken_by }.
 */
export const restoreCmsRevision = withMetrics(
  "cms_revisions",
  "update",
  async (
    client: DBClient,
    contentId: string,
    actorId: string,
    expectedLockVersion: number,
    revisionId: string,
    settings: string[],
  ) =>
    client.rpc("cms_restore_revision", {
      p_content_id: contentId,
      p_actor: actorId,
      p_expected_lock_version: expectedLockVersion,
      p_revision_id: revisionId,
      p_settings: settings,
    }),
);

/**
 * Puts the draft back to what is on the site. Returns what a save returns, plus
 * kept_revision_id: the version that holds the draft it replaced.
 */
export const discardCmsChanges = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, actorId: string, expectedLockVersion: number) =>
    client.rpc("cms_discard_changes", {
      p_content_id: contentId,
      p_actor: actorId,
      p_expected_lock_version: expectedLockVersion,
    }),
);

/** One page of a post's versions, newest first, plus one more row when there is a next page. */
export const listCmsRevisions = withMetrics(
  "cms_revisions",
  "select",
  async (client: DBClient, contentId: string, page: number, pageSize: number) =>
    client
      .from("cms_revisions")
      .select("id, kind, created_at, created_by, agent_name, title:snapshot->>title, word_count:snapshot->>word_count")
      .eq("content_id", contentId)
      .order("created_at", { ascending: false })
      // Versions from the same moment keep one order on every page.
      .order("id")
      .range((page - 1) * pageSize, page * pageSize),
);

/** One revision with its full snapshot, for comparing with the draft. */
export const getCmsRevision = withMetrics(
  "cms_revisions",
  "select",
  async (client: DBClient, contentId: string, revisionId: string) =>
    client
      .from("cms_revisions")
      .select("id, kind, created_at, created_by, agent_name, snapshot")
      .eq("content_id", contentId)
      .eq("id", revisionId)
      .maybeSingle(),
);

/** The version a live post was last published with, from which cms_discard_changes restores. Every publish stores one. */
export const getCmsPublishedRevision = withMetrics(
  "cms_revisions",
  "select",
  async (client: DBClient, contentId: string) =>
    client
      .from("cms_revisions")
      .select("id, kind, created_at, created_by, agent_name, snapshot")
      .eq("content_id", contentId)
      .eq("kind", "publish")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
);

/** The settings a restore leaves alone unless asked, as the post has them now. */
export const selectCmsSettings = withMetrics("cms_content", "select", async (client: DBClient, id: string) =>
  client
    .from("cms_content")
    .select("status, publish_at, slug, canonical_url, noindex, is_featured, pinned_rank, comments_enabled")
    .eq("id", id)
    .maybeSingle(),
);

/** The same settings as a version has them. */
export const selectCmsRevisionSettings = withMetrics(
  "cms_revisions",
  "select",
  async (client: DBClient, contentId: string, revisionId: string) =>
    client
      .from("cms_revisions")
      .select(
        "slug:snapshot->slug, canonical_url:snapshot->canonical_url, noindex:snapshot->noindex, is_featured:snapshot->is_featured, pinned_rank:snapshot->pinned_rank, comments_enabled:snapshot->comments_enabled",
      )
      .eq("content_id", contentId)
      .eq("id", revisionId)
      .maybeSingle(),
);
