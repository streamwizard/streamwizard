"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { duplicateCmsContent, getCmsContentSummary } from "@repo/supabase/queries/cms/content";
import { logged } from "@/lib/admin-log/logged";
import {
  CmsError,
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { copyTitle, placeholderSlug } from "@/lib/cms/draft";
import { cmsIdSchema } from "@/schemas/cms";

const GONE = "That post doesn't exist anymore, or it's in the trash.";

const duplicateSchema = z.object({ id: cmsIdSchema(GONE) });

interface DuplicateContentResult extends CmsActionResult {
  /** The new draft. */
  id: string | null;
}

/**
 * Copies a post's saved draft into a new one. cms_duplicate decides what comes
 * along, in one transaction. Neither the original nor the site changes.
 */
export async function duplicateContentAction(input: { id: string }): Promise<DuplicateContentResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id } = parseCmsInput(duplicateSchema, input);
    const { data: original, error: readError } = await getCmsContentSummary(supabaseAdmin, id);
    if (readError) throw readError;
    if (!original) throw new CmsError(GONE);

    const copy = { contentId: id, actorId: actor, title: copyTitle(original.title), slug: placeholderSlug() };
    const { data, error } = await logged(actor, "cms.duplicate", { target: id }, () => duplicateCmsContent(supabaseAdmin, copy));
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });
    revalidatePath("/content");
    return { error: null, id: data };
  } catch (error) {
    return { ...toCmsActionError(error, "duplicate content", "Couldn't duplicate it. Try again?"), id: null };
  }
}
