"use server";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { keepBothCmsDrafts } from "@repo/supabase/queries/cms/content";
import { ActionError } from "@/lib/actions/action-error";
import { parseCmsInput, requireCmsAdmin, throwContentError, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import type { ContentDraft } from "@/lib/cms/draft";
import { BAD_DRAFT, CHANGED, keepBothSchema, storedDraft, type KeepBothRequest } from "@/lib/cms/save-draft";
import { classifyContentError } from "@/lib/cms/publish/content-errors";
import { GONE, loadTheirVersion } from "@/lib/cms/their-version";
import type { TheirVersion } from "@/types/cms";

interface KeepBothResult extends CmsActionResult {
  /** They saved again since: nothing was kept, and this is what the post is now. */
  theirs: TheirVersion | null;
  /** Asking again won't help. */
  final: boolean;
}

/**
 * Puts the post as it is and this draft of it under Revisions, before the
 * editor goes on with one of the two. The post doesn't change.
 */
export async function keepBothAction(raw: KeepBothRequest): Promise<KeepBothResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, type, draft, contentVersion } = parseCmsInput(keepBothSchema, raw, BAD_DRAFT);
    const { args } = storedDraft(type, draft as ContentDraft);
    const { error } = await keepBothCmsDrafts(supabaseAdmin, { contentId: id, actorId: actor, contentVersion, ...args });
    if (error) {
      if (classifyContentError(error).kind === "conflict")
        return { error: CHANGED, theirs: await loadTheirVersion(id, actor), final: true };
      throwContentError(error, { conflict: CHANGED, notFound: GONE });
    }
    return { error: null, theirs: null, final: false };
  } catch (error) {
    const failure = toCmsActionError(error, "keep both sides of a conflict", "Couldn't keep your version, so nothing changed. Try again?");
    return { ...failure, theirs: null, final: error instanceof ActionError };
  }
}
