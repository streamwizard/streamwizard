"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { discardCmsChanges } from "@repo/supabase/queries/cms/revisions";
import { logged } from "@/lib/admin-log/logged";
import {
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { restoredSchema, restoreNotes } from "@/lib/cms/restore/restore-settings";
import { CHANGED } from "@/lib/cms/save-draft";
import { GONE } from "@/lib/cms/their-version";
import { cmsIdSchema, lockVersionSchema } from "@/schemas/cms";

// Going back to what is on the site. Only the draft changes, never the site.

const discardSchema = z.object({ id: cmsIdSchema(GONE), lockVersion: lockVersionSchema });
const discardedSchema = restoredSchema.extend({ kept_revision_id: guidSchema.nullable() });

interface DiscardResult extends CmsActionResult {
  /** The post's new lock version. Null when nothing was discarded. */
  lockVersion: number | null;
  /** The version that holds the discarded draft. Null when it was the same as the site already. */
  keptRevisionId: string | null;
  /** What didn't come back, a sentence each. */
  notes: string[];
}

/** Puts the draft back to what is on the site. The draft it replaces stays in the history. */
export async function discardChangesAction(input: { id: string; lockVersion: number }): Promise<DiscardResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion } = parseCmsInput(discardSchema, input);
    const { data, error } = await logged(actor, "cms.discard-changes", { target: id }, () =>
      discardCmsChanges(supabaseAdmin, id, actor, lockVersion),
    );
    if (error) throwContentError(error, { conflict: CHANGED, notFound: GONE });
    const discarded = discardedSchema.parse(data);
    revalidatePath(`/content/${id}`, "layout");
    return {
      error: null,
      lockVersion: discarded.lock_version,
      keptRevisionId: discarded.kept_revision_id,
      notes: restoreNotes(discarded),
    };
  } catch (error) {
    const failure = toCmsActionError(error, "discard changes", "Couldn't discard the changes. Try again?");
    return { ...failure, lockVersion: null, keptRevisionId: null, notes: [] };
  }
}
