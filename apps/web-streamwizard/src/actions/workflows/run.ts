"use server";

import { guidSchema } from "@repo/schemas/ids";
import { getRunForReplay, getWorkflowForEdit } from "@repo/supabase/queries/workflows/manage";
import { getStep } from "@repo/workflows/catalog/registry";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { NeutralEventSchema } from "@repo/workflows/events/types";
import { dashboardEventId, tryItEvent } from "@repo/workflows/messages";
import { applySampleValues, TryItValuesSchema } from "@repo/workflows/try-it";
import { ActionError, toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { requestTestRun } from "@/lib/workflows/persist";

const SIGNED_OUT = "Your session ran out. Refresh the page and sign in again.";

/** The streamer as the sample viewer. The name is only shown in their own test messages. */
function streamerRef(ctx: { broadcasterId: string; user: { user_metadata?: Record<string, unknown> } }) {
  const meta = ctx.user.user_metadata ?? {};
  const login = typeof meta.preferred_username === "string" ? meta.preferred_username : "you";
  const name = typeof meta.nickname === "string" ? meta.nickname : typeof meta.name === "string" ? meta.name : login;
  return { id: ctx.broadcasterId, login: login.slice(0, 50), name: name.slice(0, 50) };
}

/**
 * "Try it": runs the saved version now on a sample event, with the streamer's
 * own test values in it when given. Chat messages go out for real, tagged [test].
 */
export async function tryWorkflow(workflowId: string, testValues: unknown = {}): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = guidSchema.safeParse(workflowId);
  if (!parsed.success) return { success: false, error: "That workflow doesn't exist." };
  const values = TryItValuesSchema.safeParse(testValues);
  if (!values.success) return { success: false, error: "One of the test values isn't valid. Check them and try again." };

  try {
    const workflow = await getWorkflowForEdit(ctx.supabase, ctx.user.id, parsed.data);
    if (!workflow?.definition) throw new ActionError("Save this workflow before trying it.");
    const definition = readDefinition(workflow.definition);
    const triggerNode = definition.nodes.find((node) => getStep(node.type)?.kind === "trigger");
    const trigger = triggerNode ? getStep(triggerNode.type) : undefined;
    if (!triggerNode || trigger?.kind !== "trigger") throw new ActionError("Pick what starts this workflow first.");

    const sample = tryItEvent(trigger.sample, triggerNode.config, streamerRef(ctx));
    const edited = applySampleValues(trigger, sample, values.data);
    if (!edited.ok) throw new ActionError(edited.message);
    await requestTestRun(ctx.user.id, { workflowId: parsed.data, event: edited.event, source: "try_it" });
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "workflows.try", "Couldn't start the test. Try again in a minute.") };
  }
}

/** "Replay this event": runs the workflow's current version again on a past run's event, as a test run. */
export async function replayWorkflowRun(runId: string): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = guidSchema.safeParse(runId);
  if (!parsed.success) return { success: false, error: "That run doesn't exist." };

  try {
    const run = await getRunForReplay(ctx.supabase, ctx.user.id, parsed.data);
    if (!run) throw new ActionError("That run is gone. History is kept for a limited time.");
    const stored = NeutralEventSchema.safeParse(run.event);
    if (!stored.success) throw new ActionError("This run's event can't be replayed.");
    const event = { ...stored.data, id: dashboardEventId("replay"), occurredAt: new Date().toISOString() };
    await requestTestRun(ctx.user.id, { workflowId: run.workflowId, event, source: "replay" });
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "workflows.replay", "Couldn't replay that event. Try again in a minute.") };
  }
}
