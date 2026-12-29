import { draftFromRow, type EditorRow } from "@repo/cms/draft/draft-row";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsPublishedRevision } from "@repo/supabase/queries/cms/revisions";
import type { ContentDraft } from "@/lib/cms/draft";
import { withPageLinks } from "@/lib/cms/editor/page-links";
import { loadDraftImages } from "@/lib/cms/media/draft-images";
import { hasUnpublishedChanges } from "@/lib/cms/unpublished";
import type { LiveText } from "./live-marks";
import { readSnapshot } from "./snapshot";

// Server-only.

const textOf = ({ body, sections }: ContentDraft): LiveText => ({ body, sections });

/**
 * The text on the site, for the marks in the editor. Null when the post isn't
 * live, or when it can't be read: the post still has to open. `opened` is the
 * draft as the editor gets it, which is the same text while nothing changed
 * since publishing.
 */
export async function loadLiveText(row: EditorRow, opened: Promise<{ draft: ContentDraft }>): Promise<LiveText | null> {
  if (!row.published) return null;
  if (!hasUnpublishedChanges(row.draft_saved_at, row.published.snapshot_at)) return textOf((await opened).draft);
  try {
    const { data, error } = await getCmsPublishedRevision(supabaseAdmin, row.id);
    if (error) throw error;
    if (!data) return null;
    const { draft } = readSnapshot(data.snapshot, row, draftFromRow(row));
    return textOf((await loadDraftImages(withPageLinks(draft))).draft);
  } catch (error) {
    reportError(error, "cms.live-text");
    return null;
  }
}
