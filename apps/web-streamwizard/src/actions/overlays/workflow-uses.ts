"use server";

import { guidSchema } from "@repo/schemas/ids";
import { getAllOverlayItemsByScene } from "@repo/supabase/queries/overlays/overlays";
import { listWorkflowsUsingOverlayItems } from "@repo/supabase/queries/workflows/manage";
import { toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import type { WorkflowUse } from "@/lib/overlays/workflow-uses";

/** The streamer's workflows whose steps use an element of this overlay, for the warning before one is deleted. */
export async function getWorkflowUses(sceneId: string): Promise<{ data: WorkflowUse[] | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = guidSchema.safeParse(sceneId);
  if (!parsed.success) return { data: null, error: "That overlay doesn't exist." };

  try {
    const { data: items, error } = await getAllOverlayItemsByScene(ctx.supabase, parsed.data);
    if (error) throw error;
    return { data: await listWorkflowsUsingOverlayItems(ctx.supabase, ctx.user.id, items.map((item) => item.id)), error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "overlays.workflow-uses", "Couldn't check which workflows use this overlay.") };
  }
}
