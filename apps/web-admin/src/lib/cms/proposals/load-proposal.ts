import { isFutureDoc, migrateDoc } from "@repo/cms";
import type { ProposedText } from "@repo/cms/agent/proposed-text";
import { contentType, draftFromRow, rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsContentForEditor } from "@repo/supabase/queries/cms/content";
import { getOpenCmsProposal } from "@repo/supabase/queries/cms/proposals";
import { CmsError } from "@/lib/cms/action";
import { draftSchema } from "@/lib/cms/draft";
import { mergeDrafts } from "@/lib/cms/editor/merge-drafts";

// Server-only.

const NEWER = "This change was made with a newer version of the editor. Reload the page and try again.";

const textSchema = draftSchema.pick({
  title: true,
  excerpt: true,
  summary: true,
  seoTitle: true,
  seoDescription: true,
  body: true,
  prerequisites: true,
  sections: true,
});

function readText(stored: unknown): ProposedText {
  const text = textSchema.parse(stored);
  const doc = (body: unknown) => {
    if (isFutureDoc(body)) throw new CmsError(NEWER);
    return migrateDoc(body).doc;
  };
  return { ...text, body: doc(text.body), sections: text.sections.map((one) => ({ ...one, body: doc(one.body) })) };
}

/** An open proposal, in the text its post has now. Null when it was decided on, or the post is gone. */
export async function loadProposal(id: string) {
  const { data: proposal, error } = await getOpenCmsProposal(supabaseAdmin, id);
  if (error) throw error;
  if (!proposal) return null;
  const { data: row, error: rowError } = await getCmsContentForEditor(supabaseAdmin, proposal.content_id);
  if (rowError) throw rowError;
  if (!row || row.deleted_at) return null;
  if (rowHasFutureBody(row)) throw new CmsError(NEWER);

  const draft = draftFromRow(row);
  const type = contentType(row);
  // Settings aren't in a proposal, so they are the same on every side.
  const merged = mergeDrafts({
    type,
    base: { ...draft, ...readText(proposal.base) },
    sent: [],
    mine: draft,
    theirs: { ...draft, ...readText(proposal.proposed) },
  });
  return {
    row,
    type,
    draft,
    /** People changed the text after the agent read it. */
    older: row.content_version !== proposal.base_version,
    clashes: merged.clashes,
    /** The draft with the change in it, and newer text left alone. */
    kept: merged.mine,
    /** The same, with the agent's text also where people wrote since. */
    replaced: merged.theirs,
  };
}
