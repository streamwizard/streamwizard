"use server";

import { revalidatePath } from "next/cache";
import { guidSchema } from "@repo/schemas/ids";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getWorkflowForEdit } from "@repo/supabase/queries/workflows/manage";
import { setShowMaker, stopSharingWorkflow, submitSharedWorkflow } from "@repo/supabase/queries/workflows/shared";
import type { Json } from "@repo/supabase/types/supabase";
import { copyShared, makeShared } from "@repo/workflows/library/shared-content";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { track } from "@/lib/tracking/track";
import { clearLibraryCache, loadSharedContent } from "@/lib/workflows/library";
import { firstPlayerId, ownTimeZone, SIGNED_OUT } from "@/lib/workflows/new-workflow";
import { checkWorkflow, persistWorkflow } from "@/lib/workflows/persist";
import { sharedSlugSchema, showMakerSchema, type ShareWorkflowInput, shareWorkflowSchema } from "@/schemas/workflows";

type Result = { success: boolean; error: string | null };

const DONE: Result = { success: true, error: null };
const failed = (error: string): Result => ({ success: false, error });

function showChanges(workflowId: string): void {
  revalidatePath("/dashboard/workflows");
  revalidatePath(`/dashboard/workflows/${workflowId}/share`);
}

/** Sends a workflow to be reviewed for the library, without what belongs to the maker's own account. */
export async function shareWorkflow(input: ShareWorkflowInput): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return failed(SIGNED_OUT);
  const parsed = shareWorkflowSchema.safeParse(input);
  if (!parsed.success) return failed(zodErrorMessage(parsed.error, "Check the name and the description."));
  const { workflowId, version, name, description, showMaker } = parsed.data;
  const changed = "This workflow changed since you opened this page. Refresh to see what you'd share now.";

  try {
    const workflow = await getWorkflowForEdit(ctx.supabase, ctx.user.id, workflowId);
    if (!workflow) throw new ActionError("That workflow doesn't exist.");
    if (workflow.version !== version) throw new ActionError(changed);
    const { result, check } = await checkWorkflow(ctx, workflow.definition);
    if (!result.definition || check.issues.length > 0) throw new ActionError("Finish this workflow before you share it.");
    const content = makeShared(result.definition) as unknown as Json;
    const sent = await submitSharedWorkflow(supabaseAdmin, { userId: ctx.user.id, workflowId, version, name, description, content, showMaker });
    if (!sent) throw new ActionError(changed);
    await track("workflow_shared", { workflow_id: workflowId }, ctx.user);
    clearLibraryCache();
    showChanges(workflowId);
    return DONE;
  } catch (error) {
    return failed(toActionError(error, "workflows.share", "Couldn't send that workflow. Try again in a minute."));
  }
}

/** Shows or hides the maker's Twitch name in the library, without a new review. */
export async function setMakerShown(workflowId: string, showMaker: boolean): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return failed(SIGNED_OUT);
  const parsed = showMakerSchema.safeParse({ workflowId, showMaker });
  if (!parsed.success) return failed("That workflow doesn't exist.");

  try {
    const found = await setShowMaker(supabaseAdmin, ctx.user.id, parsed.data.workflowId, parsed.data.showMaker);
    if (!found) throw new ActionError("You're not sharing that workflow anymore. Refresh the page.");
    clearLibraryCache();
    showChanges(parsed.data.workflowId);
    return DONE;
  } catch (error) {
    return failed(toActionError(error, "workflows.show-maker", "Couldn't change that. Try again in a minute."));
  }
}

export async function stopSharing(workflowId: string): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return failed(SIGNED_OUT);
  const parsed = guidSchema.safeParse(workflowId);
  if (!parsed.success) return failed("That workflow doesn't exist.");

  try {
    await stopSharingWorkflow(supabaseAdmin, ctx.user.id, parsed.data);
    await track("workflow_unshared", { workflow_id: parsed.data }, ctx.user);
    clearLibraryCache();
    showChanges(parsed.data);
    return DONE;
  } catch (error) {
    return failed(toActionError(error, "workflows.stop-sharing", "Couldn't take it out of the library. Try again in a minute."));
  }
}

/** Makes the streamer's own copy of a workflow from the library, switched off. */
export async function createWorkflowFromShared(slug: string, timeZone: string): Promise<{ data: { workflowId: string } | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: SIGNED_OUT };
  const parsed = sharedSlugSchema.safeParse(slug);

  try {
    const [shared, overlayPlayerId] = await Promise.all([parsed.success ? loadSharedContent(parsed.data) : null, firstPlayerId(ctx)]);
    if (!shared) throw new ActionError("That workflow isn't in the library anymore.");
    const saved = await persistWorkflow(ctx, {
      target: { source: "library", shared_workflow_id: shared.id },
      name: shared.name,
      definition: copyShared(shared.content, { timeZone: ownTimeZone(timeZone), overlayPlayerId }),
      enabled: false,
      expectedVersion: null,
    });
    revalidatePath("/dashboard/workflows");
    return { data: { workflowId: saved.workflowId }, error: null };
  } catch (error) {
    return { data: null, error: toActionError(error, "workflows.create-from-shared", "Couldn't copy that workflow. Try again in a minute.") };
  }
}
