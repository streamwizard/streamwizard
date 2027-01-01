"use server";

import { deleteWorkflow } from "@/actions/workflows/manage";
import { tryAuthContext } from "@/lib/auth";
import { SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { workflowIdsSchema } from "@/schemas/workflows";

/** Deletes the workflows that were ticked in the table, one by one: each takes its command along and tells the engine. */
export async function deleteWorkflows(workflowIds: string[]): Promise<{ success: boolean; error: string | null }> {
  if (!(await tryAuthContext())) return { success: false, error: SIGNED_OUT };
  const parsed = workflowIdsSchema.safeParse(workflowIds);
  if (!parsed.success) return { success: false, error: "Those workflows don't exist. Refresh the page." };
  const ids = new Set(parsed.data);
  const errors: string[] = [];
  for (const id of ids) {
    const { error } = await deleteWorkflow(id);
    if (error) errors.push(error);
  }
  if (errors.length === 0) return { success: true, error: null };
  // With one of them, or none gone, the reason itself says more.
  return { success: false, error: errors.length === ids.size ? errors[0]! : "Some workflows couldn't be deleted. Try those again in a minute." };
}
