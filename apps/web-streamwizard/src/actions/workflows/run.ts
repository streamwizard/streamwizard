"use server";

import { guidSchema } from "@repo/schemas/ids";
import { getRunForReplay, getWorkflowForEdit } from "@repo/supabase/queries/workflows/manage";
import { getStep } from "@repo/workflows/catalog/registry";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { NeutralEventSchema } from "@repo/workflows/events/types";
import { dashboardEventId, tryItEvent } from "@repo/workflows/messages";
import { TwitchApi } from "@repo/twitch-api";
import { channelSettings } from "@repo/user-state";
import type { TriggerDef } from "@repo/workflows/catalog/types";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { applySampleValues, type TryItValues, TryItValuesSchema } from "@repo/workflows/try-it";
import { type PreviewAction, previewTryIt, savedValuesUsed, typedPeople, withTwitchUser } from "@repo/workflows/try-it-preview";
import { eventPerson } from "@repo/workflows/events/person";
import { readStateValues } from "@repo/workflows/variables/state-values";
import { ActionError, toActionError } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { track } from "@/lib/tracking/track";
import { countLookup } from "@/lib/twitch/lookup-limits";
import { channelValues, viewerValues } from "@/lib/values/services";
import { checkWorkflow, requestTestRun } from "@/lib/workflows/persist";
import { TEST_CHANNEL, testNeedsChannel, testNeedsRoles } from "@/lib/workflows/try-it-channel";
import { withDiscordNames } from "@/server/workflows/discord-names";
import { discordTestEvent } from "@/server/workflows/discord-test";

const SIGNED_OUT = "Your session ran out. Refresh the page and sign in again.";

/**
 * The streamer as the sample viewer, as Twitch knows them. Supabase keeps
 * Twitch's login under `name` and the name people see under `nickname`. Not from
 * user_metadata: that also takes in the name of a Discord they connect.
 */
function streamerRef(ctx: Pick<AuthContext, "broadcasterId" | "user">) {
  const twitch = ctx.user.identities?.find(({ provider, id }) => provider === "twitch" && id === ctx.broadcasterId)?.identity_data;
  const login = typeof twitch?.name === "string" ? twitch.name : "you";
  const name = typeof twitch?.nickname === "string" ? twitch.nickname : login;
  return { id: ctx.broadcasterId, login: login.slice(0, 50), name: name.slice(0, 50) };
}

const TWITCH_LOGIN = /^[a-z0-9_]{1,25}$/;

/** A typed name as the real Twitch account, so a test shouts out, clips and greets that channel. */
async function twitchAccount(userId: string, name: string): Promise<{ id: string; login: string; name: string }> {
  const login = name.toLowerCase().replace(/\s+/g, "");
  if (!TWITCH_LOGIN.test(login)) throw new ActionError(`"${name}" isn't a Twitch username.`);
  countLookup(userId);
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

function triggerOf(definition: WorkflowDefinition): { trigger: TriggerDef; config: Record<string, unknown> } {
  const node = definition.nodes.find((n) => getStep(n.type)?.kind === "trigger");
  const trigger = node ? getStep(node.type) : undefined;
  if (!node || trigger?.kind !== "trigger") throw new ActionError("Pick what starts this workflow first.");
  return { trigger, config: node.config };
}

/** The trigger's sample with the streamer standing in for whoever did it. In Discord it also happens in their own server. */
async function sampleEvent(ctx: AuthContext, definition: WorkflowDefinition, channelId: string): Promise<TestRun> {
  const { trigger, config } = triggerOf(definition);
  if (trigger.provider !== "discord") return { trigger, event: tryItEvent(trigger.sample, config, streamerRef(ctx)) };
  if (!channelId && testNeedsChannel(definition)) throw new ActionError("Pick the channel this test happens in first.");
  return { trigger, event: await discordTestEvent(ctx.user.id, streamerRef(ctx), trigger, { config, channelId, needsRoles: testNeedsRoles(definition) }) };
}

/**
 * The event a Try it runs on: the sample with the streamer's edited values in
 * place, and every typed name swapped for that real Twitch account.
 */
async function testRun(ctx: AuthContext, definition: WorkflowDefinition, testValues: TryItValues): Promise<TestRun> {
  const { [TEST_CHANNEL]: channelId = "", ...values } = testValues;
  const { trigger, event: sample } = await sampleEvent(ctx, definition, String(channelId));
  const edited = applySampleValues(trigger, sample, values);
  if (!edited.ok) throw new ActionError(edited.message);
  let event = edited.event;
  for (const person of typedPeople(trigger, values)) {
    event = withTwitchUser(event, person.prefix, await twitchAccount(ctx.user.id, person.name));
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
  const { result, check } = await checkWorkflow(ctx, rawDraft);
  if (check.issues.length > 0 || !result.definition) throw new ActionError(check.issues[0]?.message ?? "Finish the steps marked in red first.");
  return result.definition;
}

/** What a test on this event will do, worked out with the saved values as they are now. */
async function previewOf(ctx: AuthContext, definition: WorkflowDefinition, trigger: TriggerDef, event: NeutralEvent): Promise<PreviewAction[]> {
  const readers = { channel: channelValues(ctx.supabase), viewer: viewerValues };
  const keys = savedValuesUsed(definition);
  const [saved, channelRules, viewerRules] = await Promise.all([
    readStateValues(readers, ctx.user.id, eventPerson(event)?.id ?? null, keys),
    keys.channel.length > 0 ? readers.channel.getDefinitions(ctx.user.id) : [],
    Promise.all(keys.viewer.map((key) => viewerValues.definition(ctx.user.id, key))),
  ]);
  const channelSettingsByKey = Object.fromEntries(channelRules.map((rule) => [rule.key, channelSettings(rule, saved.state?.[rule.key])]));
  const viewerSettings = Object.fromEntries(
    viewerRules.flatMap((rule) => (rule ? [[rule.key, { type: rule.value_type, allowNegative: rule.allow_negative, defaultValue: rule.default_value }]] : [])),
  );
  return withDiscordNames(ctx.user.id, definition, previewTryIt(definition, trigger, event, { ...saved, channelSettings: channelSettingsByKey, viewerSettings }));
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
    return { actions: await previewOf(ctx, definition, trigger, event), error: null };
  } catch (error) {
    return { actions: [], error: toActionError(error, "workflows.try_preview", "Couldn't check this test. Try again in a minute.") };
  }
}

/**
 * "Try it": runs the saved version now on a sample event, with the streamer's
 * own test values in it when given. A typed name is that real Twitch account.
 * Its actions are real; messages are tagged [test].
 */
export async function tryWorkflow(workflowId: string, testValues: unknown = {}): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const args = parseTryArgs(workflowId, testValues);
  if ("error" in args) return { success: false, error: args.error };

  try {
    const { event } = await testRun(ctx, await savedDefinition(ctx, args.id), args.values);
    await requestTestRun(ctx.user.id, { workflowId: args.id, event, source: "try_it" });
    await track("workflow_tested", { workflow_id: args.id, source: "try_it" }, ctx.user);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "workflows.try", "Couldn't start the test. Try again in a minute.") };
  }
}

/** A past run's workflow and event. */
async function pastRun(ctx: AuthContext, runId: string): Promise<{ workflowId: string; event: NeutralEvent }> {
  const id = guidSchema.safeParse(runId);
  if (!id.success) throw new ActionError("That run doesn't exist.");
  const run = await getRunForReplay(ctx.supabase, ctx.user.id, id.data);
  if (!run) throw new ActionError("That run is gone. History is kept for a limited time.");
  const stored = NeutralEventSchema.safeParse(run.event);
  if (!stored.success) throw new ActionError("This run's event can't be replayed.");
  return { workflowId: run.workflowId, event: stored.data };
}

/** What replaying a run will really do now, for the question before it runs. */
export async function previewReplay(runId: string): Promise<{ actions: PreviewAction[]; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { actions: [], error: SIGNED_OUT };
  try {
    const { workflowId, event } = await pastRun(ctx, runId);
    const definition = await savedDefinition(ctx, workflowId);
    return { actions: await previewOf(ctx, definition, triggerOf(definition).trigger, event), error: null };
  } catch (error) {
    return { actions: [], error: toActionError(error, "workflows.replay_preview", "Couldn't check that run. Try again in a minute.") };
  }
}

/** "Replay this event": runs the workflow's current version again on a past run's event, as a test run. */
export async function replayWorkflowRun(runId: string): Promise<{ success: boolean; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };

  try {
    const run = await pastRun(ctx, runId);
    const event = { ...run.event, id: dashboardEventId("replay"), occurredAt: new Date().toISOString() };
    await requestTestRun(ctx.user.id, { workflowId: run.workflowId, event, source: "replay" });
    await track("workflow_tested", { workflow_id: run.workflowId, source: "replay" }, ctx.user);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "workflows.replay", "Couldn't replay that event. Try again in a minute.") };
  }
}
