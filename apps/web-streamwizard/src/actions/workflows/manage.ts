"use server";

import { revalidatePath } from "next/cache";
import { guidSchema } from "@repo/schemas/ids";
import { listOverlayElements, WORKFLOW_PLAYER_ITEM_TYPE } from "@repo/supabase/queries/overlays/workflow-players";
import { deleteWorkflow as deleteWorkflowRow, getWorkflowForEdit, setWorkflowEnabled as setEnabledRow } from "@repo/supabase/queries/workflows/manage";
import { WorkflowOnLimitError } from "@repo/supabase/queries/workflows/workflows";
import { getStep } from "@repo/workflows/catalog/registry";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { startInTimeZone } from "@repo/workflows/definition/time-zone";
import { isTimeZone } from "@repo/workflows/schedule/schedule";
import { getTemplate } from "@repo/workflows/templates/templates";
import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { loadWorkflowLimits } from "@/lib/workflows/limits";
import { blockedReason, checkWorkflow, notifyWorkflowChanged, onLimitMessage, persistWorkflow } from "@/lib/workflows/persist";
import { setWorkflowEnabledSchema, templateSlugSchema } from "@/schemas/workflows";

const SIGNED_OUT = "Your session ran out. Refresh the page and sign in again.";

/** The on/off switch. Switching on checks the saved version again, so a stale page can't turn on a broken workflow. */
export async function setWorkflowEnabled(workflowId: string, enabled: boolean): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = setWorkflowEnabledSchema.safeParse({ workflowId, enabled });
  if (!parsed.success) return { success: false, error: "That workflow doesn't exist." };

  try {
    if (parsed.data.enabled) {
      const workflow = await getWorkflowForEdit(ctx.supabase, ctx.user.id, parsed.data.workflowId);
      if (!workflow?.definition) throw new ActionError("Save this workflow before switching it on.");
      const { check } = await checkWorkflow(ctx, workflow.definition);
      const reason = blockedReason(check);
      if (reason) throw new ActionError(reason);
    }
    const found = await setEnabledRow(ctx.supabase, ctx.user.id, parsed.data.workflowId, parsed.data.enabled).catch(async (error) => {
      if (!(error instanceof WorkflowOnLimitError)) throw error;
      throw new ActionError(onLimitMessage((await loadWorkflowLimits(ctx.user.id)).max_workflows));
    });
    if (!found) throw new ActionError("That workflow doesn't exist.");
    await notifyWorkflowChanged(ctx.user.id, parsed.data.workflowId);
    revalidatePath("/dashboard/workflows");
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
    const found = await deleteWorkflowRow(ctx.supabase, ctx.user.id, parsed.data);
    if (!found) throw new ActionError("That workflow doesn't exist.");
    await notifyWorkflowChanged(ctx.user.id, parsed.data);
    revalidatePath("/dashboard/workflows");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "workflows.delete", "Couldn't delete that workflow. Try again in a minute.") };
  }
}

/** The browser's timezone, or UTC when it isn't one. */
function ownTimeZone(timeZone: unknown): string {
  return typeof timeZone === "string" && timeZone.length <= 64 && isTimeZone(timeZone) ? timeZone : "UTC";
}

/**
 * Makes a workflow from a template, switched off so the streamer can look it
 * over first. Steps that play in an overlay get the streamer's first visible
 * Workflow player; without one they stay unset and the builder asks for it.
 */
export async function createWorkflowFromTemplate(slug: string, timeZone: string): Promise<{ data: { workflowId: string } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: SIGNED_OUT };
  const parsed = templateSlugSchema.safeParse(slug);
  const template = parsed.success ? getTemplate(parsed.data) : undefined;
  if (!template) return { data: null, error: "That template doesn't exist." };

  try {
    const players = template.needsOverlayPlayer ? await listOverlayElements(ctx.supabase, ctx.user.id, WORKFLOW_PLAYER_ITEM_TYPE) : [];
    const player = players.find((p) => p.isVisible) ?? null;
    const saved = await persistWorkflow(ctx, {
      workflowId: null,
      name: template.name,
      definition: { ...template.build({ overlayItemId: player?.id ?? null }), timeZone: ownTimeZone(timeZone) },
      enabled: false,
      expectedVersion: null,
    });
    revalidatePath("/dashboard/workflows");
    return { data: { workflowId: saved.workflowId }, error: null };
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
  const zone = ownTimeZone(timeZone);

  try {
    const saved = await persistWorkflow(ctx, {
      workflowId: null,
      name: step.label,
      definition: { ...startInTimeZone(definitionWithTrigger(step.type), "trigger", zone), timeZone: zone },
      enabled: false,
      expectedVersion: null,
    });
    revalidatePath("/dashboard/workflows");
    return { data: { workflowId: saved.workflowId }, error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.create-blank", "Couldn't make that workflow. Try again in a minute.") };
  }
}
