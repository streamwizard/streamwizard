import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsContentForEditor } from "@repo/supabase/queries/cms/content";
import { getCmsPublishedRevision, getCmsRevision } from "@repo/supabase/queries/cms/revisions";
import { draftFromRow } from "@repo/cms/draft/draft-row";
import { readSnapshot } from "./snapshot";
import { LIVE_VERSION, PLANNED_VERSION } from "./revision-kinds";

// Server-only.

/**
 * A post's draft next to one of its versions, or next to what is on the site
 * (LIVE_VERSION). For PLANNED_VERSION it is the planned update next to what is
 * on the site: `draft` is the update then, and `planned` its version. Null when
 * either is gone, or the post isn't on the site.
 */
export async function loadVersion(contentId: string, revisionId: string) {
  const live = revisionId === LIVE_VERSION || revisionId === PLANNED_VERSION;
  const [{ data: row, error }, revision] = await Promise.all([
    getCmsContentForEditor(supabaseAdmin, contentId),
    live ? getCmsPublishedRevision(supabaseAdmin, contentId) : getCmsRevision(supabaseAdmin, contentId, revisionId),
  ]);
  if (error) throw error;
  if (revision.error) throw revision.error;
  if (!row || !revision.data || (live && !row.published)) return null;

  const draft = draftFromRow(row);
  const version = readSnapshot(revision.data.snapshot, row, draft);
  // Merging two tags changes the live copy, and leaves the versions alone (cms_discard_changes does the same).
  if (live && row.published) version.draft.tagIds = row.published.tag_ids;
  const loaded = { row, draft, revision: revision.data, version, live, planned: null };
  if (revisionId !== PLANNED_VERSION) return loaded;

  if (!row.planned_revision_id) return null;
  const planned = await getCmsRevision(supabaseAdmin, contentId, row.planned_revision_id);
  if (planned.error) throw planned.error;
  if (!planned.data) return null;
  return { ...loaded, draft: readSnapshot(planned.data.snapshot, row, draft).draft, planned: planned.data };
}
