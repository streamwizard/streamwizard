import { pageOutline } from "@repo/cms";
import { draftFromRow } from "@repo/cms/draft/draft-row";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsContentForEditor } from "@repo/supabase/queries/cms/content";

// Server-only: the Discord message about a comment names the heading it is about.

/**
 * What the heading a comment is about says, in the saved draft. Null when it
 * isn't there: never a reason to refuse the comment, so this doesn't throw.
 */
export async function commentHeading(contentId: string, anchor: string): Promise<string | null> {
  try {
    const { data: row, error } = await getCmsContentForEditor(supabaseAdmin, contentId);
    if (error) throw error;
    if (!row) return null;
    const { body, sections } = draftFromRow(row);
    return pageOutline(body, sections).toc.find((entry) => entry.anchor === anchor)?.text || null;
  } catch (error) {
    reportError(error, "cms.comment-heading", { contentId });
    return null;
  }
}
