"use server";

import { reportError } from "@repo/sentry";
import { listChatCommands } from "@repo/supabase/queries/commands/chat-commands";
import { deleteWorkflow, getReadyMadeWorkflow } from "@repo/supabase/queries/workflows/manage";
import { commandUsed } from "@repo/workflows/catalog/command";
import { READY_MADE, type ReadyMade } from "@repo/workflows/templates/ready-made";
import { revalidatePath } from "next/cache";
import { setWorkflowEnabled } from "@/actions/workflows/manage";
import { ActionError, toActionError } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { ownTimeZone, SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { persistWorkflow } from "@/lib/workflows/persist";
import { readyMadeSchema } from "@/schemas/commands";
import { makeTemplateCommand } from "@/server/commands/save";

/** Makes the workflow, switched off, and its command, or neither. Gives the workflow's id. */
async function make(ctx: AuthContext, template: ReadyMade, timeZone: string): Promise<string> {
  const { workflowId } = await persistWorkflow(ctx, {
    target: { source: "ready_made", template: template.slug },
    name: template.name,
    definition: { ...template.build({ overlayItemId: null }), timeZone: ownTimeZone(timeZone) },
    enabled: false,
    expectedVersion: null,
  });
  const refusal = await makeTemplateCommand(ctx, workflowId, template.command);
  if (refusal === null) return workflowId;
  // Nobody has seen it, so it doesn't stay behind.
  await deleteWorkflow(ctx.supabase, ctx.user.id, workflowId).catch((problem) => reportError(problem, "commands.drop-ready-made", { userId: ctx.user.id }));
  throw new ActionError(refusal);
}

/** The workflow that is there already, with its command again when that was deleted. */
async function repair(ctx: AuthContext, workflow: { id: string; triggerType: string | null }, template: ReadyMade): Promise<string> {
  if (workflow.triggerType !== commandUsed.type) throw new ActionError(`Something else starts "${template.name}" now. Delete that workflow, and switch this on again.`);
  const hasCommand = (await listChatCommands(ctx.supabase, ctx.user.id)).some((command) => command.workflow_id === workflow.id);
  const refusal = hasCommand ? null : await makeTemplateCommand(ctx, workflow.id, template.command);
  if (refusal !== null) throw new ActionError(refusal);
  return workflow.id;
}

/**
 * Makes a ready-made command that is a workflow, and switches it on when asked.
 * `workflowId` is there once it is made, also when it can't be on yet, like
 * with a Twitch permission that is missing.
 */
export async function makeReadyMade(input: { id: string; enabled: boolean; timeZone: string }): Promise<{ success: boolean; error: string | null; workflowId?: string }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = readyMadeSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "That command doesn't exist any more. Refresh the page." };
  try {
    const template = READY_MADE[parsed.data.id];
    const existing = await getReadyMadeWorkflow(ctx.supabase, ctx.user.id, template.slug);
    const workflowId = existing ? await repair(ctx, existing, template) : await make(ctx, template, parsed.data.timeZone);
    revalidatePath("/dashboard/commands");
    revalidatePath("/dashboard/workflows");
    return { ...(parsed.data.enabled ? await setWorkflowEnabled(workflowId, true) : { success: true, error: null }), workflowId };
  } catch (error) {
    return { success: false, error: toActionError(error, "commands.make-ready-made", "Couldn't switch that command on. Try again in a minute.") };
  }
}
