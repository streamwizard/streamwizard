import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/**
 * CMS preview links. Only the sha256 of a token is stored, as PostgREST bytea
 * text ("\x" + hex). Service-role client only: the public preview page looks a
 * token up with it after hashing the one in the URL.
 */

type DBClient = SupabaseClient<Database>;

/** `editor`: made by the editor, for the admin working on the draft. `share`: sent to someone. */
export type CmsPreviewPurpose = "editor" | "share";

const LINK_COLUMNS = "id, label, created_by, expires_at, created_at, last_opened_at";

export interface CmsPreviewTokenInput {
  contentId: string;
  tokenHash: string;
  expiresAt: string;
  createdBy: string;
  purpose: CmsPreviewPurpose;
  label: string | null;
}

export const insertCmsPreviewToken = withMetrics(
  "cms_preview_tokens",
  "insert",
  async (client: DBClient, input: CmsPreviewTokenInput) =>
    client
      .from("cms_preview_tokens")
      .insert({
        content_id: input.contentId,
        token_hash: input.tokenHash,
        expires_at: input.expiresAt,
        created_by: input.createdBy,
        purpose: input.purpose,
        label: input.label,
      })
      .select(LINK_COLUMNS)
      .single(),
);

/** Shared links that still work, newest first. */
export const listActiveCmsPreviewTokens = withMetrics(
  "cms_preview_tokens",
  "select",
  async (client: DBClient, contentId: string) =>
    client
      .from("cms_preview_tokens")
      .select(LINK_COLUMNS)
      .eq("content_id", contentId)
      .eq("purpose", "share")
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false }),
);

/**
 * Gives an editor link that still works a new end time. Only for the admin it
 * was made for, and never for a shared link: that one ends when the admin who
 * sent it said. No row back means the link can't be extended.
 */
export const extendCmsEditorPreviewToken = withMetrics(
  "cms_preview_tokens",
  "update",
  async (client: DBClient, input: { id: string; contentId: string; createdBy: string; expiresAt: string }) =>
    client
      .from("cms_preview_tokens")
      .update({ expires_at: input.expiresAt })
      .eq("id", input.id)
      .eq("content_id", input.contentId)
      .eq("created_by", input.createdBy)
      .eq("purpose", "editor")
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .select("id")
      .maybeSingle(),
);

export const revokeCmsPreviewToken = withMetrics(
  "cms_preview_tokens",
  "update",
  async (client: DBClient, id: string, contentId: string) =>
    client
      .from("cms_preview_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", id)
      .eq("content_id", contentId)
      .is("revoked_at", null),
);

/** Turns off every shared link of a post. The editor's own keep working. */
export const revokeSharedCmsPreviewTokens = withMetrics(
  "cms_preview_tokens",
  "update",
  async (client: DBClient, contentId: string) =>
    client
      .from("cms_preview_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("content_id", contentId)
      .eq("purpose", "share")
      .is("revoked_at", null),
);

/** Notes that a shared link was opened, unless that was already noted since `unlessSince`. */
export const markCmsPreviewOpened = withMetrics(
  "cms_preview_tokens",
  "update",
  async (client: DBClient, id: string, openedAt: Date, unlessSince: Date) =>
    client
      .from("cms_preview_tokens")
      .update({ last_opened_at: openedAt.toISOString() })
      .eq("id", id)
      .eq("purpose", "share")
      .or(`last_opened_at.is.null,last_opened_at.lt.${unlessSince.toISOString()}`),
);

/** Deletes the links of one kind that ended before a moment. `count` says how many. */
export const deleteEndedCmsPreviewTokens = withMetrics(
  "cms_preview_tokens",
  "delete",
  async (client: DBClient, purpose: CmsPreviewPurpose, endedBefore: Date) =>
    client
      .from("cms_preview_tokens")
      .delete({ count: "exact" })
      .eq("purpose", purpose)
      .lt("expires_at", endedBefore.toISOString()),
);

/** The token and the working copy it shows, with everything the article needs. */
export const getCmsPreviewByHash = withMetrics(
  "cms_preview_tokens",
  "select",
  async (client: DBClient, tokenHash: string) =>
    client
      .from("cms_preview_tokens")
      .select(
        `id, purpose, last_opened_at, expires_at, revoked_at,
       content:cms_content(
         id, type, status, slug, title, excerpt, summary, body, word_count, reading_time_minutes, difficulty,
         estimated_minutes, prerequisites, challenge, cover_asset_id, og_asset_id, seo_title, seo_description,
         canonical_url, noindex, primary_category_id, is_featured, pinned_rank, publish_at, first_published_at,
         content_updated_at, deleted_at, lock_version,
         sections:cms_guide_sections(id, position, title, anchor, body),
         credits:cms_content_authors(position, author_id,
           author:cms_authors(id, slug, name, role_title, deleted_at, avatar:cms_assets(key, focus_x, focus_y))),
         categories:cms_content_categories(category_id, category:cms_categories(id, slug, name)),
         tags:cms_content_tags(tag_id, tag:cms_tags(id, slug, name)),
         related:cms_related_content!cms_related_content_content_id_fkey(position, related_id)
       )`,
      )
      .eq("token_hash", tokenHash)
      .maybeSingle(),
);
