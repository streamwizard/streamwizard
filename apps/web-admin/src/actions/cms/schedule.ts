"use server";

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { dismissCmsScheduleFailure } from "@repo/supabase/queries/cms/schedule";
import { parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import { cmsIdSchema } from "@/schemas/cms";

// What happens after a schedule didn't work. Scheduling itself is in publish.ts.

/**
 * The admin has seen that a schedule failed: takes the banner off the post and
 * the badge off the list. No lock check, since the post itself doesn't change.
 */
export async function dismissScheduleFailureAction(rawId: string): Promise<CmsActionResult> {
  try {
    await requireCmsAdmin();
    const id = parseCmsInput(cmsIdSchema("That post doesn't exist anymore."), rawId);
    const { error } = await dismissCmsScheduleFailure(supabaseAdmin, id);
    if (error) throw error;
    revalidatePath("/content", "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "dismiss schedule failure", "Couldn't dismiss it. Try again?");
  }
}
