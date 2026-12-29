"use server";

import { WorkflowChangedError } from "@repo/supabase/queries/workflows/workflows";
import { revalidatePath } from "next/cache";
import { toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { persistWorkflow, type SavedWorkflow } from "@/lib/workflows/persist";
import { type SaveWorkflowInput, saveWorkflowSchema } from "@/schemas/workflows";

/**
 * "Save" in the builder. An unfinished workflow saves too, so nothing is
 * lost, but it stays off until every step is filled in and Twitch allows it.
 * `changedElsewhere`: another tab saved this workflow in the meantime, so
 * nothing was saved and the streamer picks which one to keep.
 */
export async function saveWorkflow(input: SaveWorkflowInput): Promise<{ data: SavedWorkflow | null; error: string | null; changedElsewhere?: boolean }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = saveWorkflowSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: zodErrorMessage(parsed.error, "That workflow doesn't look right.") };

  try {
    const { workflowId, ...changes } = parsed.data;
    const data = await persistWorkflow(ctx, { target: { workflowId }, ...changes });
    revalidatePath("/dashboard/workflows");
    // Its commands show its name, and whether it is on.
    revalidatePath("/dashboard/commands", "layout");
    return { data, error: null };
  } catch (error) {
    if (error instanceof WorkflowChangedError) return { data: null, error: "This workflow was changed somewhere else.", changedElsewhere: true };
    return { data: null, error: toActionError(error, "workflows.save", "Couldn't save your workflow. Try again in a minute.") };
  }
}
