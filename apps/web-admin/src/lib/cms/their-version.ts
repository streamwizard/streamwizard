import { getCmsContentForEditor } from "@repo/supabase/queries/cms/content";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { LockedPostError } from "@/lib/cms/action";
import { draftFromRow, rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { NEWER } from "@/lib/cms/editor/conflict-text";
import { withPageLinks } from "@/lib/cms/editor/page-links";
import { loadDraftImages } from "@/lib/cms/media/draft-images";
import { loadCmsPeople } from "@/lib/cms/people";
import { loadNamesOf } from "@/lib/cms/revisions/names";
import type { TheirVersion } from "@/types/cms";

// Server-only: the post as someone else saved it, for an editor whose save came second.

export const GONE = "That post doesn't exist anymore, or it's in the trash.";

/** What the database's cms_not_found means for a post that was open: nothing deletes one for good. */
export const inTheTrash = () => new LockedPostError(GONE, "trash");
export const needsNewerEditor = () => new LockedPostError(NEWER, "newer");

/** The post as it is now, the way the editor opens it. `actor` is the admin who runs into it. */
export async function loadTheirVersion(id: string, actor: string): Promise<TheirVersion> {
  const { data: row, error } = await getCmsContentForEditor(supabaseAdmin, id);
  if (error) throw error;
  if (!row || row.deleted_at) throw inTheTrash();
  if (rowHasFutureBody(row)) throw needsNewerEditor();

  const stored = draftFromRow(row);
  const ids = { author: stored.authorIds, category: stored.categoryIds, tag: stored.tagIds, post: stored.relatedIds };
  const [{ draft, images }, names, person] = await Promise.all([
    loadDraftImages(withPageLinks(stored)),
    loadNamesOf((kind) => ids[kind]),
    loadCmsPeople([row.draft_saved_by]),
  ]);
  const own = row.draft_saved_by === actor;
  return {
    draft,
    images,
    names,
    lockVersion: row.lock_version,
    contentVersion: row.content_version,
    savedAt: row.draft_saved_at,
    by: own ? null : (person(row.draft_saved_by)?.name ?? null),
    own,
  };
}
