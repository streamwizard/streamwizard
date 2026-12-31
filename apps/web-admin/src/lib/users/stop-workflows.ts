import { cmsTags } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { switchOffAllWorkflows } from "@repo/supabase/queries/workflows/manage";
import { stopSharingAllWorkflows } from "@repo/supabase/queries/workflows/shared";
import { revalidateCms } from "@/lib/cms/publish/revalidate";

/**
 * Switches off everything a user automated and takes what they shared out of
 * the public library. The site keeps its library pages for an hour, so it is
 * told to read them again, once the workflows are really out.
 */
export async function stopWorkflows(userId: string): Promise<void> {
  await Promise.all([
    switchOffAllWorkflows(supabaseAdmin, userId),
    stopSharingAllWorkflows(supabaseAdmin, userId).then(() => revalidateCms([cmsTags.workflows], "immediate")),
  ]);
}
