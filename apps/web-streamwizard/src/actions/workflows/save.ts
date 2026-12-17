"use server";

import { revalidatePath } from "next/cache";
import { toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { persistWorkflow, type SavedWorkflow } from "@/lib/workflows/persist";
import { type SaveWorkflowInput, saveWorkflowSchema } from "@/schemas/workflows";

/**
 * "Save" in the builder. An unfinished workflow saves too, so nothing is
 * lost, but it stays off until every step is filled in and Twitch allows it.
 */
export async function saveWorkflow(input: SaveWorkflowInput): Promise<{ data: SavedWorkflow | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = saveWorkflowSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: zodErrorMessage(parsed.error, "That workflow doesn't look right.") };

  try {
    const data = await persistWorkflow(ctx, parsed.data);
    revalidatePath("/dashboard/workflows");
    return { data, error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.save", "Couldn't save your workflow. Try again in a minute.") };
  }
}
