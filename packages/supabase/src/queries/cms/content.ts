import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/**
 * CMS posts and guides: the admin-only working copy, its revisions and the
 * save/restore/trash functions. Service-role client only; the public site
 * reads cms_content_published instead.
 */

type DBClient = SupabaseClient<Database>;
export type CmsContent = Database["public"]["Tables"]["cms_content"]["Row"];
/** Same values as ContentType in @repo/cms, which this package can't import. */
export type CmsContentType = "blog" | "guide" | "challenge";
export type CmsContentStatus = "draft" | "scheduled" | "published" | "archived";

export type CmsContentSort = "updated" | "published" | "title";

export interface CmsContentListFilters {
  type?: CmsContentType;
  /** 'scheduled' has the live posts with a planned update too. 'schedule_failed': the schedule didn't go through and nobody dealt with it yet. */
  status?: CmsContentStatus | "schedule_failed";
  /** Where the draft stands with the other admins: 'requested', 'changes', 'approved'. */
  reviewState?: string;
  authorId?: string;
  categoryId?: string;
  /** Only posts in the trash; otherwise only posts outside it. */
  trash?: boolean;
  sort?: CmsContentSort;
}

/** One row of the admin list. Typed by hand: the filter embeds make the select string dynamic. */
export interface CmsContentListRow {
  id: string;
  type: string;
  status: string;
  review_state: string;
  reviewed_at: string | null;
  title: string;
  slug: string;
  updated_at: string;
  /** When the content itself last changed. Null when nothing was saved since it was created. */
  draft_saved_at: string | null;
  /** When a scheduled post, or the planned update of a live one, goes live. */
  publish_at: string | null;
  planned_revision_id: string | null;
  first_published_at: string | null;
  deleted_at: string | null;
  schedule_error: string | null;
  published: { snapshot_at: string } | null;
  /** How it was read in the 30 days up to `measured_at`. Null until it was counted once. */
  stats: { views: number; readers: number; finished: number; measured_at: string } | null;
  credits: { position: number; author: { id: string; name: string } | null }[];
}

const LIST_COLUMNS =
  "id, type, status, review_state, reviewed_at, title, slug, updated_at, draft_saved_at, publish_at, planned_revision_id, first_published_at, deleted_at, schedule_error, published:cms_content_published(snapshot_at), stats:cms_content_stats(views, readers, finished, measured_at), credits:cms_content_authors(position, author:cms_authors(id, name))";

export const listCmsContent = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, filters: CmsContentListFilters, page: number, pageSize: number) => {
    // The filter embeds are separate aliases, so the credits shown stay complete.
    const select = [
      LIST_COLUMNS,
      filters.authorId ? "author_filter:cms_content_authors!inner(author_id)" : null,
      filters.categoryId ? "category_filter:cms_content_categories!inner(category_id)" : null,
    ]
      .filter(Boolean)
      .join(", ");

    let query = client.from("cms_content").select(select, { count: "exact" });
    query = filters.trash ? query.not("deleted_at", "is", null) : query.is("deleted_at", null);
    if (filters.type) query = query.eq("type", filters.type);
    if (filters.status === "schedule_failed") query = query.not("schedule_error", "is", null);
    else if (filters.status === "scheduled") query = query.or("status.eq.scheduled,planned_revision_id.not.is.null");
    else if (filters.status) query = query.eq("status", filters.status);
    if (filters.reviewState) query = query.eq("review_state", filters.reviewState);
    if (filters.authorId) query = query.eq("author_filter.author_id", filters.authorId);
    if (filters.categoryId) query = query.eq("category_filter.category_id", filters.categoryId);

    switch (filters.sort ?? "updated") {
      case "published":
        query = query.order("first_published_at", { ascending: false, nullsFirst: false });
        break;
      case "title":
        query = query.order("title");
        break;
      default:
        query = query.order("updated_at", { ascending: false });
    }
    // Last sort field: rows with the same value (untitled posts) keep one order on every page.
    return query
      .order("id")
      .range((page - 1) * pageSize, page * pageSize - 1)
      .overrideTypes<CmsContentListRow[], { merge: false }>();
  },
);

/** The same rows for posts already picked by a search, in no particular order. */
export const listCmsContentByIds = withMetrics("cms_content", "select", async (client: DBClient, ids: string[]) =>
  client
    .from("cms_content")
    .select(LIST_COLUMNS)
    .in("id", ids)
    .overrideTypes<CmsContentListRow[], { merge: false }>(),
);

export const insertCmsContent = withMetrics(
  "cms_content",
  "insert",
  async (client: DBClient, input: { type: CmsContentType; slug: string; createdBy: string; challenge?: Json | null }) =>
    client
      .from("cms_content")
      .insert({
        type: input.type,
        slug: input.slug,
        // Required for challenges (cms_content_challenge_fields_check), null for everything else.
        challenge: input.challenge ?? null,
        created_by: input.createdBy,
        updated_by: input.createdBy,
      })
      .select("id")
      .single(),
);

/** A new draft with a post's content and none of its settings (the lists are in the migration). Returns its id. */
export const duplicateCmsContent = withMetrics(
  "cms_content",
  "insert",
  async (client: DBClient, input: { contentId: string; actorId: string; title: string; slug: string }) =>
    client.rpc("cms_duplicate", {
      p_content_id: input.contentId,
      p_actor: input.actorId,
      p_title: input.title,
      p_slug: input.slug,
    }),
);

/** The working copy with everything the editor shows. */
export const getCmsContentForEditor = withMetrics("cms_content", "select", async (client: DBClient, id: string) =>
  client
    .from("cms_content")
    .select(
      "*, sections:cms_guide_sections(id, position, title, anchor, body), credits:cms_content_authors(author_id, position), categories:cms_content_categories(category_id), tags:cms_content_tags(tag_id), related:cms_related_content!cms_related_content_content_id_fkey(related_id, position), published:cms_content_published(snapshot_at, slug, tag_ids), planned:cms_revisions!cms_content_planned_revision_id_fkey(created_at), stats:cms_content_stats(views, readers, finished, read_seconds, top_links, measured_at)",
    )
    .eq("id", id)
    .order("position", { referencedTable: "cms_guide_sections" })
    .maybeSingle(),
);

/** Just enough to name a post in a log line or a toast. */
export const getCmsContentSummary = withMetrics("cms_content", "select", async (client: DBClient, id: string) =>
  client
    .from("cms_content")
    .select("id, type, status, title, slug, lock_version, deleted_at")
    .eq("id", id)
    .maybeSingle(),
);

/**
 * The format stamp (`{ v }`) of every body a post has stored, without loading
 * the bodies: this runs on every autosave.
 */
export const getCmsBodyStamps = withMetrics("cms_content", "select", async (client: DBClient, id: string) =>
  client
    .from("cms_content")
    .select("attrs:body->attrs, sections:cms_guide_sections(attrs:body->attrs)")
    .eq("id", id)
    .maybeSingle(),
);

/**
 * When the content last changed, as long as the post is still at the version a
 * save just left. No row when it moved on: the time could be someone else's.
 */
export const selectCmsDraftSavedAt = withMetrics(
  "cms_content",
  "select",
  async (client: DBClient, id: string, lockVersion: number) =>
    client.from("cms_content").select("draft_saved_at").eq("id", id).eq("lock_version", lockVersion).maybeSingle(),
);

/**
 * What a save is checked on. A text version with the number of the save lets an
 * editor go on from its own last save, and passes over a publish in between. A
 * lock version refuses both.
 */
export type CmsDraftCheck =
  | { lockVersion: number }
  | { contentVersion: number; editorId: string; saveNumber: number };

export interface SaveCmsDraftInput {
  contentId: string;
  actorId: string;
  expected: CmsDraftCheck;
  fields: Record<string, Json>;
  sections: Json | null;
  authorIds: string[] | null;
  categoryIds: string[] | null;
  tagIds: string[] | null;
  relatedIds: string[] | null;
  revision: "autosave" | "manual" | "restore" | "none";
}

/** One transaction behind the version check: fields, sections and credits. Returns { lock_version, content_version, updated_at, left_out }. */
export const saveCmsDraft = withMetrics("cms_content", "update", async (client: DBClient, input: SaveCmsDraftInput) =>
  client.rpc("cms_save_draft", {
    p_content_id: input.contentId,
    p_actor: input.actorId,
    ...("lockVersion" in input.expected
      ? { p_expected_lock_version: input.expected.lockVersion }
      : {
          // No default in SQL, and null there: only the text is checked.
          p_expected_lock_version: null as unknown as number,
          p_expected_content_version: input.expected.contentVersion,
          p_editor_id: input.expected.editorId,
          p_save_number: input.expected.saveNumber,
        }),
    p_fields: input.fields,
    p_sections: input.sections ?? undefined,
    p_author_ids: input.authorIds ?? undefined,
    p_category_ids: input.categoryIds ?? undefined,
    p_tag_ids: input.tagIds ?? undefined,
    p_related_ids: input.relatedIds ?? undefined,
    p_revision: input.revision,
  }),
);

/** The titles of these posts, trashed ones included. */
export const listCmsContentTitles = withMetrics("cms_content", "select", async (client: DBClient, ids: string[]) =>
  client.from("cms_content").select("id, title").in("id", ids),
);

/** Posts and guides to pick as related posts. */
export const listCmsContentOptions = withMetrics("cms_content", "select", async (client: DBClient) =>
  client
    .from("cms_content")
    .select("id, type, title, slug, status, published:cms_content_published(slug)")
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(300),
);

/** The live author linked to an account, if any: the default byline for that admin's new posts. */
export const selectCmsAuthorForUser = withMetrics("cms_authors", "select", async (client: DBClient, userId: string) =>
  client.from("cms_authors").select("id").eq("user_id", userId).is("deleted_at", null).maybeSingle(),
);
