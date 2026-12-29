"use server";

import type { ReadOnlyReason } from "@repo/cms/edit-lock";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { keepBothCmsDrafts } from "@repo/supabase/queries/cms/revisions";
import { ActionError } from "@/lib/actions/action-error";
import { logged } from "@/lib/admin-log/logged";
import { lockedBy, parseCmsInput, requireCmsAdmin, throwContentError, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import type { ContentDraft } from "@/lib/cms/draft";
import { BAD_DRAFT, CHANGED, keepBothSchema, storedDraft, type KeepBothRequest } from "@/lib/cms/save-draft";
import { classifyContentError } from "@/lib/cms/publish/content-errors";
import { GONE, inTheTrash, loadTheirVersion } from "@/lib/cms/their-version";
import type { TheirVersion } from "@/types/cms";

interface KeepBothResult extends CmsActionResult {
  /** They saved again since: nothing was kept, and this is what the post is now. */
  theirs: TheirVersion | null;
  /** Asking again won't help. */
  final: boolean;
  /** Nothing in this post can be changed now. */
  locked?: ReadOnlyReason;
}

/**
 * Puts the post as it is and this draft of it under Revisions, before the
 * editor goes on with one of the two. The post doesn't change.
 */
export async function keepBothAction(raw: KeepBothRequest): Promise<KeepBothResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, type, draft, contentVersion } = parseCmsInput(keepBothSchema, raw, BAD_DRAFT);
    const { args } = await storedDraft(type, draft as ContentDraft);
    const { error } = await logged(actor, "cms.keep-both", { target: id }, () =>
      keepBothCmsDrafts(supabaseAdmin, { contentId: id, actorId: actor, contentVersion, ...args }),
    );
    if (error) {
      const { kind: why } = classifyContentError(error);
      if (why === "not_found") throw inTheTrash();
      if (why === "conflict")
        return { error: CHANGED, theirs: await loadTheirVersion(id, actor), final: true };
      throwContentError(error, { conflict: CHANGED, notFound: GONE });
    }
    return { error: null, theirs: null, final: false };
  } catch (error) {
    const failure = toCmsActionError(error, "keep both sides of a conflict", "Couldn't keep your version, so nothing changed. Try again?");
    return { ...failure, theirs: null, final: error instanceof ActionError, ...lockedBy(error) };
  }
}
