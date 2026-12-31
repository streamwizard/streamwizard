"use server";

import { listChatCommands } from "@repo/supabase/queries/commands/chat-commands";
import { revalidatePath } from "next/cache";
import { deleteWorkflow } from "@/actions/workflows/manage";
import { toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { commandIdsSchema } from "@/schemas/commands";
import { removeCommands } from "@/server/commands/remove";

/**
 * Deletes the commands that were ticked in the table. A ready-made one goes
 * with the workflow it is made of; a workflow the streamer made stays.
 * One that is gone already is fine: that is what was asked.
 */
export async function deleteCommands(commandIds: string[]): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = commandIdsSchema.safeParse(commandIds);
  if (!parsed.success) return { success: false, error: "Those commands don't exist. Refresh the page." };

  try {
    const chosen = new Set(parsed.data);
    const rows = (await listChatCommands(ctx.supabase, ctx.user.id)).filter(({ id }) => chosen.has(id));
    const workflowIds = rows.flatMap(({ workflow, workflow_id }) => (workflow?.readyMade && workflow_id ? [workflow_id] : []));
    const others = rows.filter(({ workflow }) => !workflow?.readyMade);

    await removeCommands(ctx, others);
    let failed: string | null = null;
    for (const workflowId of workflowIds) failed = (await deleteWorkflow(workflowId)).error ?? failed;

    revalidatePath("/dashboard/commands", "layout");
    revalidatePath("/dashboard/workflows/[id]", "page");
    return failed ? { success: false, error: "Some commands couldn't be removed. Try those again in a minute." } : { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "commands.delete-many", "Couldn't remove those commands. Try again in a minute.") };
  }
}
