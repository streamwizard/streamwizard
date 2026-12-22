"use server";

import { guidSchema } from "@repo/schemas/ids";
import { getRunForReplay, getWorkflowForEdit } from "@repo/supabase/queries/workflows/manage";
import { getStep } from "@repo/workflows/catalog/registry";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { NeutralEventSchema } from "@repo/workflows/events/types";
import { dashboardEventId, tryItEvent } from "@repo/workflows/messages";
import { TwitchApi } from "@repo/twitch-api";
import type { TriggerDef } from "@repo/workflows/catalog/types";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { applySampleValues, type TryItValues, TryItValuesSchema } from "@repo/workflows/try-it";
import { type PreviewAction, previewTryIt, typedPeople, withTwitchUser } from "@repo/workflows/try-it-preview";
import { ActionError, toActionError } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { checkWorkflow, requestTestRun } from "@/lib/workflows/persist";

const SIGNED_OUT = "Your session ran out. Refresh the page and sign in again.";

/** The streamer as the sample viewer. The name is only shown in their own test messages. */
function streamerRef(ctx: { broadcasterId: string; user: { user_metadata?: Record<string, unknown> } }) {
  const meta = ctx.user.user_metadata ?? {};
  const login = typeof meta.preferred_username === "string" ? meta.preferred_username : "you";
  const name = typeof meta.nickname === "string" ? meta.nickname : typeof meta.name === "string" ? meta.name : login;
  return { id: ctx.broadcasterId, login: login.slice(0, 50), name: name.slice(0, 50) };
}

const TWITCH_LOGIN = /^[a-z0-9_]{1,25}$/;

/** A typed name as the real Twitch account, so a test shouts out, clips and greets that channel. */
async function twitchAccount(name: string): Promise<{ id: string; login: string; name: string }> {
  const login = name.toLowerCase().replace(/\s+/g, "");
  if (!TWITCH_LOGIN.test(login)) throw new ActionError(`"${name}" isn't a Twitch username.`);
  const user = await new TwitchApi().search.lookupUserByLogin(login);
  if (!user) throw new ActionError(`There's no Twitch account called ${name}.`);
  return { id: user.id, login: user.login, name: user.display_name };
}

type TestRun = { trigger: TriggerDef; event: NeutralEvent };

/** The version a test runs: the last one saved. */
async function savedDefinition(ctx: AuthContext, workflowId: string): Promise<WorkflowDefinition> {
  const workflow = await getWorkflowForEdit(ctx.supabase, ctx.user.id, workflowId);
  if (!workflow?.definition) throw new ActionError("Save this workflow before trying it.");
  return readDefinition(workflow.definition);
}

/**
 * The event a Try it runs on: the trigger's sample with the streamer standing
 * in for the viewer, their edited values in place, and every typed name
 * swapped for that real Twitch account.
 */
async function testRun(ctx: AuthContext, definition: WorkflowDefinition, values: TryItValues): Promise<TestRun> {
  const triggerNode = definition.nodes.find((node) => getStep(node.type)?.kind === "trigger");
  const trigger = triggerNode ? getStep(triggerNode.type) : undefined;
  if (!triggerNode || trigger?.kind !== "trigger") throw new ActionError("Pick what starts this workflow first.");

  const sample = tryItEvent(trigger.sample, triggerNode.config, streamerRef(ctx));
  const edited = applySampleValues(trigger, sample, values);
  if (!edited.ok) throw new ActionError(edited.message);
  let event = edited.event;
  for (const person of typedPeople(trigger, values)) {
    event = withTwitchUser(event, person.prefix, await twitchAccount(person.name));
  }
  return { trigger, event };
}

function parseTryArgs(workflowId: string, testValues: unknown): { id: string; values: TryItValues } | { error: string } {
  const parsed = guidSchema.safeParse(workflowId);
  if (!parsed.success) return { error: "That workflow doesn't exist." };
  const values = TryItValuesSchema.safeParse(testValues);
  if (!values.success) return { error: "One of the test values isn't valid. Check them and try again." };
  return { id: parsed.data, values: values.data };
}

/** The builder's unsaved edits, passing the same checks as a save. */
async function checkedDraft(ctx: AuthContext, rawDraft: unknown): Promise<WorkflowDefinition> {
  const { result } = await checkWorkflow(ctx, rawDraft);
  if (!result.ok || !result.definition) throw new ActionError(result.issues[0]?.message ?? "Finish the steps marked in red first.");
  return result.definition;
}

/**
 * What a Try it with these values will really do, for the warning before it
 * runs. With unsaved edits the builder sends them as `rawDraft`: the warning is
 * about what will run once they're saved, and nothing is saved here.
 */
export async function previewTryWorkflow(
  workflowId: string,
  testValues: unknown = {},
  rawDraft?: unknown,
): Promise<{ actions: PreviewAction[]; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { actions: [], error: SIGNED_OUT };
  const args = parseTryArgs(workflowId, testValues);
  if ("error" in args) return { actions: [], error: args.error };
  try {
    const definition = rawDraft === undefined ? await savedDefinition(ctx, args.id) : await checkedDraft(ctx, rawDraft);
    const { trigger, event } = await testRun(ctx, definition, args.values);
    return { actions: previewTryIt(definition, trigger, event), error: null };
  } catch (error) {
    return { actions: [], error: toActionError(error, "workflows.try_preview", "Couldn't check this test. Try again in a minute.") };
  }
}

/**
 * "Try it": runs the saved version now on a sample event, with the streamer's
 * own test values in it when given. A typed name is that real Twitch account.
 * Its actions are real; chat messages are tagged [test].
 */
export async function tryWorkflow(workflowId: string, testValues: unknown = {}): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const args = parseTryArgs(workflowId, testValues);
  if ("error" in args) return { success: false, error: args.error };

  try {
    const { event } = await testRun(ctx, await savedDefinition(ctx, args.id), args.values);
    await requestTestRun(ctx.user.id, { workflowId: args.id, event, source: "try_it" });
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
