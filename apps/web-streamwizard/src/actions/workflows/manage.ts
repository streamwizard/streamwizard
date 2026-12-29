"use server";

import { revalidatePath } from "next/cache";
import { guidSchema } from "@repo/schemas/ids";
import { deleteWorkflow as deleteWorkflowRow, getWorkflowForEdit, setWorkflowEnabled as setEnabledRow } from "@repo/supabase/queries/workflows/manage";
import { deleteChatCommand, listChatCommands } from "@repo/supabase/queries/commands/chat-commands";
import { WorkflowCommandError, WorkflowOnLimitError } from "@repo/supabase/queries/workflows/workflows";
import { getStep } from "@repo/workflows/catalog/registry";
import type { ValidatedTrigger } from "@repo/workflows/definition/validate";
import { type TemplateDiscord, withDiscord } from "@repo/workflows/templates/template";
import { getTemplate } from "@repo/workflows/templates/templates";
import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { track } from "@/lib/tracking/track";
import { makeTemplateValues } from "@/lib/values/make-value";
import { loadWorkflowLimits } from "@/lib/workflows/limits";
import { blockedReason, checkWorkflow, DISCORD_SILENT, notifyWorkflowChanged, onLimitRefusal, persistWorkflow } from "@/lib/workflows/persist";
import { firstPlayerId, makeBlankWorkflow, ownTimeZone, SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { clearLibraryCache } from "@/lib/workflows/library";
import { setWorkflowEnabledSchema, templateDiscordSchema, templateSlugSchema } from "@/schemas/workflows";
import { makeTemplateCommand } from "@/server/commands/save";
import { commandRefusal, refreshDiscordTriggers, savedTrigger } from "@/server/workflows/discord-commands";

/** The on/off switch. Switching on checks the saved version again, so a stale page can't turn on a broken workflow. */
export async function setWorkflowEnabled(workflowId: string, enabled: boolean): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = setWorkflowEnabledSchema.safeParse({ workflowId, enabled });
  if (!parsed.success) return { success: false, error: "That workflow doesn't exist." };

  try {
    let checked: ValidatedTrigger | null = null;
    if (parsed.data.enabled) {
      const workflow = await getWorkflowForEdit(ctx.supabase, ctx.user.id, parsed.data.workflowId);
      if (!workflow?.definition) throw new ActionError("Save this workflow before switching it on.");
      const { result, check, unanswered } = await checkWorkflow(ctx, workflow.definition, workflow.id);
      const reason = blockedReason(check) ?? (unanswered.length > 0 ? DISCORD_SILENT : null);
      if (reason) throw new ActionError(reason);
      checked = result.trigger;
    }
    const trigger = await savedTrigger(ctx, parsed.data.workflowId);
    const found = await setEnabledRow(ctx.supabase, ctx.user.id, parsed.data.workflowId, parsed.data.enabled).catch(async (error) => {
      if (error instanceof WorkflowOnLimitError) throw await onLimitRefusal(ctx, (await loadWorkflowLimits(ctx.user.id)).max_workflows);
      if (error instanceof WorkflowCommandError) throw await commandRefusal(ctx, parsed.data.workflowId, checked);
      throw error;
    });
    if (!found) throw new ActionError("That workflow doesn't exist.");
    await notifyWorkflowChanged(ctx.user.id, parsed.data.workflowId);
    refreshDiscordTriggers(ctx.user.id, [trigger]);
    await track("workflow_enabled_toggled", { workflow_id: parsed.data.workflowId, enabled: parsed.data.enabled }, ctx.user);
    revalidatePath("/dashboard/workflows");
    // Its commands go on and off with it.
    revalidatePath("/dashboard/commands", "layout");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "workflows.set-enabled", "Couldn't switch that workflow. Try again in a minute.") };
  }
}

export async function deleteWorkflow(workflowId: string): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = guidSchema.safeParse(workflowId);
  if (!parsed.success) return { success: false, error: "That workflow doesn't exist." };

  try {
    const trigger = await savedTrigger(ctx, parsed.data);
    const commands = (await listChatCommands(ctx.supabase, ctx.user.id)).filter((command) => command.workflow_id === parsed.data && command.workflow?.readyMade);
    const found = await deleteWorkflowRow(ctx.supabase, ctx.user.id, parsed.data);
    if (!found) throw new ActionError("That workflow doesn't exist.");
    // A ready-made command is back to how it started: off, with nothing left of it.
    await Promise.all(commands.map(({ id }) => deleteChatCommand(ctx.supabase, ctx.user.id, id)));
    await notifyWorkflowChanged(ctx.user.id, parsed.data);
    refreshDiscordTriggers(ctx.user.id, [trigger]);
    await track("workflow_deleted", { workflow_id: parsed.data }, ctx.user);
    // A shared workflow leaves the library with it.
    clearLibraryCache();
    revalidatePath("/dashboard/workflows");
    revalidatePath("/dashboard/commands", "layout");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "workflows.delete", "Couldn't delete that workflow. Try again in a minute.") };
  }
}

/**
 * Makes a workflow from a template, switched off so the streamer can look it
 * over first. Steps that play in an overlay get the streamer's first visible
 * Workflow player; without one they stay unset and the builder asks for it.
 * `discord`: the server and channel the streamer picked for it; the check on
 * every save says so when one isn't theirs.
 * `noCommand`: why the command that should start it couldn't be made.
 */
export async function createWorkflowFromTemplate(
  slug: string,
  timeZone: string,
  discord: TemplateDiscord = {},
): Promise<{ data: { workflowId: string; noCommand: string | null } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: SIGNED_OUT };
  const parsed = templateSlugSchema.safeParse(slug);
  const template = parsed.success ? getTemplate(parsed.data) : undefined;
  if (!template) return { data: null, error: "That template doesn't exist." };
  const picked = templateDiscordSchema.safeParse(discord);
  if (!picked.success) return { data: null, error: "Pick a Discord channel from the list." };

  try {
    const overlayItemId = template.needsOverlayPlayer ? await firstPlayerId(ctx) : null;
    await makeTemplateValues(ctx, template.values);
    const saved = await persistWorkflow(ctx, {
      target: { source: "template", template: template.slug },
      name: template.name,
      definition: { ...withDiscord(template.build({ overlayItemId }), picked.data), timeZone: ownTimeZone(timeZone) },
      enabled: false,
      expectedVersion: null,
    });
    const noCommand = template.command ? await makeTemplateCommand(ctx, saved.workflowId, template.command) : null;
    if (template.command) revalidatePath("/dashboard/commands", "layout");
    revalidatePath("/dashboard/workflows");
    return { data: { workflowId: saved.workflowId, noCommand }, error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.create-from-template", "Couldn't make that workflow. Try again in a minute.") };
  }
}

/** "Start from scratch": a workflow that only knows what starts it, switched off, in the browser's timezone. */
export async function createBlankWorkflow(triggerType: string, timeZone: string): Promise<{ data: { workflowId: string } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: SIGNED_OUT };
  const step = typeof triggerType === "string" && triggerType.length <= 80 ? getStep(triggerType) : undefined;
  if (step?.kind !== "trigger" || step.hidden) return { data: null, error: "Pick what starts this workflow." };

  try {
    const workflowId = await makeBlankWorkflow(ctx, step, step.label, timeZone);
    revalidatePath("/dashboard/workflows");
    return { data: { workflowId }, error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.create-blank", "Couldn't make that workflow. Try again in a minute.") };
  }
}
