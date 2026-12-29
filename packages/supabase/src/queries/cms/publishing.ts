import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/** Moving a post on and off the public site, and in and out of the trash. Service-role client only. Later goes through schedule.ts. */

type DBClient = SupabaseClient<Database>;

/**
 * Puts the working copy on the site, or pushes a live post's changes ("Update").
 * Returns { before, after, lock_version, first_publish, refresh_id }; before/after
 * are the public footprints for tagsForChange, refresh_id the refresh it queued.
 */
export const publishCmsContent = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, actorId: string, expectedLockVersion: number, minorEdit: boolean) =>
    client.rpc("cms_publish", {
      p_content_id: contentId,
      p_actor: actorId,
      p_expected_lock_version: expectedLockVersion,
      p_minor_edit: minorEdit,
    }),
);

/** Takes a live post off the site, back to draft or into the archive. Returns { before, lock_version, refresh_id }. */
export const unpublishCmsContent = withMetrics(
  "cms_content",
  "update",
  async (
    client: DBClient,
    contentId: string,
    actorId: string,
    expectedLockVersion: number,
    toStatus: "draft" | "archived",
  ) =>
    client.rpc("cms_unpublish", {
      p_content_id: contentId,
      p_actor: actorId,
      p_expected_lock_version: expectedLockVersion,
      p_to_status: toStatus,
    }),
);

/**
 * Archived back to draft. Archived posts aren't on the site, so this is a
 * plain status change behind the lock check. No row back: it moved meanwhile.
 */
export const unarchiveCmsContent = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, actorId: string, expectedLockVersion: number) =>
    client
      .from("cms_content")
      .update({ status: "draft", lock_version: expectedLockVersion + 1, updated_by: actorId })
      .eq("id", contentId)
      .eq("status", "archived")
      .eq("lock_version", expectedLockVersion)
      .is("deleted_at", null)
      .select("lock_version")
      .maybeSingle(),
);

/** Takes it off the site (if it was on) and into the trash. Returns { before, refresh_id }. */
export const trashCmsContent = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, contentId: string, actorId: string, expectedLockVersion: number | null) =>
    client.rpc("cms_trash", {
      p_content_id: contentId,
      p_actor: actorId,
      // null skips the lock check (trash from the list). The generated type
      // says number because the SQL argument has no default.
      p_expected_lock_version: expectedLockVersion as number,
    }),
);

/**
 * To the trash: up to `limit` drafts without anything in them that nobody
 * touched for `untouchedFor`. Returns their ids; see cms_is_empty_draft.
 */
export const trashEmptyCmsDrafts = withMetrics(
  "cms_content",
  "update",
  async (client: DBClient, untouchedFor: string, limit: number) =>
    client.rpc("cms_trash_empty_drafts", { p_untouched: untouchedFor, p_limit: limit }),
);

/** Out of the trash, as a draft. */
export const untrashCmsContent = withMetrics("cms_content", "update", async (client: DBClient, contentId: string) =>
  client
    .from("cms_content")
    .update({ deleted_at: null, status: "draft" })
    .eq("id", contentId)
    .not("deleted_at", "is", null)
    .select("id")
    .maybeSingle(),
);
