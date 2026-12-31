import "server-only";
import type { Json } from "@repo/supabase/types/supabase";
import type { WorkflowOrigin } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { countWorkflows, getWorkflowForEdit } from "@repo/supabase/queries/workflows/manage";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { saveWorkflowVersion, WorkflowCommandError, WorkflowCountLimitError, WorkflowOnLimitError } from "@repo/supabase/queries/workflows/workflows";
import { broadcastToUser } from "@repo/ws-client";
import { nodesMissingScopes } from "@repo/workflows/catalog/scopes";
import { usedStepTypes } from "@repo/workflows/definition/graph";
import { readDefinition } from "@repo/workflows/definition/migrate";
import { usedOverlayItems } from "@repo/workflows/definition/overlay-items";
import { DEFINITION_SCHEMA_VERSION } from "@repo/workflows/definition/schema";
import { type ValidationIssue, validateDefinition } from "@repo/workflows/definition/validate";
import { WORKFLOW_MESSAGE_TYPES, type WorkflowTestMessage } from "@repo/workflows/messages";
import { ActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import { accountMediaUrl } from "@/lib/media/asset-url";
import { track } from "@/lib/tracking/track";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";
import { commandWithNameOf } from "@/server/commands/names";
import { checkDiscordPicks } from "@/server/workflows/discord-check";
import { checkDiscordCommand, commandRefusal, refreshDiscordTriggers, savedTrigger } from "@/server/workflows/discord-commands";
import { checkedInDiscord } from "@/server/workflows/discord-picks";
import { eventProvider } from "@repo/workflows/events/types";
import { waitTopics } from "@repo/workflows/waits/waits";

/**
 * The checks and the write behind every save: the builder's "Save", a new
 * workflow from a template, and switching one on. The plan's limits and the
 * definition are checked here on the server, whatever the page sent.
 */

export type WorkflowCheck = {
  /** Plain-words problems, each tied to a node where it has one. Empty when it's ready to run. */
  issues: ValidationIssue[];
  /** Fine to save, but not to have on: another workflow that is on, or a command of theirs, has the same name. */
  issuesWhileOn: ValidationIssue[];
  /** Nodes whose Twitch permission is missing ("Reconnect Twitch"). */
  missingScopeNodes: string[];
  stepCount: number;
  maxSteps: number;
};

export type SavedWorkflow = WorkflowCheck & {
  workflowId: string;
  enabled: boolean;
  version: number;
  /** Why it can't be on, in one sentence. Null when it can. */
  blocked: string | null;
  /** It was ready-made and got more than it came with: what that means, in one sentence. */
  becameOwn: string | null;
};

/**
 * Where a workflow's pictures must live: the user's own folder on the media
 * CDN (the media library's keys, @repo/storage/asset-key). With no CDN set up
 * there can be no pictures, so nothing matches.
 */
function mediaPrefix(userId: string): string {
  return accountMediaUrl(userId) ?? "media-not-configured:";
}

/**
 * Checks a definition against the user's plan, their Twitch permissions and
 * their Discord servers. `workflowId`: the saved workflow it is, to compare its
 * slash command with those of the others.
 */
export async function checkWorkflow(ctx: AuthContext, rawDefinition: unknown, workflowId: string | null = null) {
  const [limits, products, link] = await Promise.all([
    loadWorkflowLimits(ctx.user.id),
    loadStepProducts(ctx.user.id),
    getTwitchLinkByUserId(ctx.supabase, ctx.user.id),
  ]);
  const result = validateDefinition(rawDefinition, {
    maxSteps: limits.max_steps_per_workflow,
    allowedStepTypes: limits.allowed_step_types,
    products,
    mediaPrefix: mediaPrefix(ctx.user.id),
    refuseUnreadValues: true,
  });
  const granted = link?.twitch_scopes ?? null;
  const missingScopeNodes = result.definition ? nodesMissingScopes(result.definition, granted) : [];
  // Without the bot's invite the definition check already says so, and there is no server to look in.
  const hasDiscord = products.includes("discord_bot");
  const [discord, command, takenName] = await Promise.all([
    hasDiscord && result.definition ? checkDiscordPicks(ctx.user.id, result.definition) : { issues: [], unanswered: [] },
    hasDiscord && workflowId !== null ? checkDiscordCommand(ctx, workflowId, result.trigger) : null,
    result.trigger ? commandWithNameOf(ctx, result.trigger) : null,
  ]);
  const check: WorkflowCheck = {
    issues: [...result.issues, ...discord.issues],
    issuesWhileOn: [
      ...(command ? [command] : []),
      ...(takenName && result.trigger ? [{ code: "invalid_config" as const, nodeId: result.trigger.nodeId, message: takenName }] : []),
    ],
    missingScopeNodes,
    stepCount: result.stepCount,
    maxSteps: limits.max_steps_per_workflow,
  };
  return { result, check, limits, hasDiscord, unanswered: discord.unanswered };
}

/** Why a workflow can't go on right now. It isn't a no: try again. */
export const DISCORD_SILENT = "Discord didn't answer, so we couldn't check your channels and roles. Try again in a minute.";

/**
 * Whether a workflow would be on with a channel, role or ping nobody checked. While
 * Discord doesn't answer, one that is on keeps the ones it had: those were
 * checked when it went on.
 */
async function runsUnchecked(ctx: AuthContext, workflowId: string, enabled: boolean | null, unanswered: readonly string[]): Promise<boolean> {
  if (unanswered.length === 0 || enabled === false) return false;
  const saved = await getWorkflowForEdit(ctx.supabase, ctx.user.id, workflowId);
  if (!saved?.enabled || !saved.definition) return enabled === true;
  const checked = checkedInDiscord(readDefinition(saved.definition));
  return unanswered.some((asked) => !checked.has(asked));
}

/** Whether a checked workflow may be switched on, and if not, why in one sentence. */
export function blockedReason(check: WorkflowCheck): string | null {
  if (check.issues.length > 0) return check.issues[0]?.message ?? "Finish the steps marked in red first.";
  if (check.missingScopeNodes.length > 0) return "Reconnect Twitch so every step can run, then switch it on.";
  return check.issuesWhileOn[0]?.message ?? null;
}

/**
 * Saves a new version. An unfinished workflow can be saved, so work isn't
 * lost, but it goes off, and stays off until it passes every check. Throws
 * WorkflowChangedError when `expectedVersion` isn't the saved version anymore.
 */
export async function persistWorkflow(
  ctx: AuthContext,
  input: {
    /** The workflow to save, or where a new one comes from. */
    target: { workflowId: string } | WorkflowOrigin;
    name: string;
    definition: unknown;
    /** Null leaves On/Off as it is. */
    enabled: boolean | null;
    /** The version the edits were made on; null saves over whatever is there. */
    expectedVersion: number | null;
  },
): Promise<SavedWorkflow> {
  const existingId = "workflowId" in input.target ? input.target.workflowId : null;
  const { result, check, limits, hasDiscord, unanswered } = await checkWorkflow(ctx, input.definition, existingId);
  // One of these comes on top of what the plan allows, and the account has each of them once.
  const readyMade = "source" in input.target && input.target.source === "ready_made" ? input.target.template : undefined;
  let count = 0;
  if (existingId === null) {
    count = await countWorkflows(ctx.supabase, ctx.user.id);
    if (!readyMade && count >= limits.max_workflows) {
      await track("workflow_limit_hit", { limit: "workflows" }, ctx.user);
      throw new ActionError(`You have ${count} of ${limits.max_workflows} workflows. Delete one to make room for a new one.`);
    }
  }
  if (!result.definition || !result.trigger) {
    throw new ActionError(check.issues[0]?.message ?? "Pick what starts this workflow first.");
  }
  const blocked = blockedReason(check);
  if (existingId !== null && blocked === null && (await runsUnchecked(ctx, existingId, input.enabled, unanswered))) {
    throw new ActionError(`${DISCORD_SILENT} Nothing was saved, and your edits are still here.`);
  }
  const before = hasDiscord && existingId !== null ? await savedTrigger(ctx, existingId) : null;

  // The database lets only the server make a ready-made one: it knows what is in it.
  const { workflowId, version, enabled, becameOwn } = await saveWorkflowVersion(readyMade ? supabaseAdmin : ctx.supabase, {
    ...(readyMade ? { userId: ctx.user.id } : {}),
    workflowId: existingId,
    name: input.name,
    enabled: blocked === null ? input.enabled : false,
    expectedVersion: input.expectedVersion,
    definition: result.definition as unknown as Json,
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    trigger: {
      provider: eventProvider(result.trigger.event),
      eventType: result.trigger.event,
      triggerType: result.trigger.type,
      config: result.trigger.config as Json,
    },
    listensTo: waitTopics(result.definition),
    overlayItemIds: usedOverlayItems(result.definition),
    readyMade,
  }).catch(async (error) => {
    // A new one is counted above, so this is a ready-made one that would become their own.
    if (error instanceof WorkflowCountLimitError && existingId !== null) {
      await track("workflow_limit_hit", { limit: "workflows" }, ctx.user);
      throw new ActionError(`You added something, so this counts as your own workflow now. You already have ${limits.max_workflows} of ${limits.max_workflows}. Take out what you added, or delete another workflow.`);
    }
    if (error instanceof WorkflowOnLimitError) throw await onLimitRefusal(ctx, limits.max_workflows);
    if (error instanceof WorkflowCommandError && existingId !== null) throw await commandRefusal(ctx, existingId, result.trigger);
    throw error;
  });
  await notifyWorkflowChanged(ctx.user.id, workflowId);
  refreshDiscordTriggers(ctx.user.id, before ? [before, result.trigger] : [result.trigger]);

  const trigger = result.trigger.type;
  if ("source" in input.target) {
    await track("workflow_created", { workflow_id: workflowId, trigger, workflow_count: readyMade ? count : count + 1, workflow_limit: limits.max_workflows, ...input.target }, ctx.user);
  } else {
    await track(
      "workflow_saved",
      {
        workflow_id: workflowId,
        trigger,
        step_types: usedStepTypes(result.definition),
        step_count: check.stepCount,
        finished: check.issues.length === 0,
        enabled,
      },
      ctx.user,
    );
    // Switching on with unsaved edits saves them in one go, so the switch is counted here.
    if (input.enabled !== null && input.enabled === enabled) {
      await track("workflow_enabled_toggled", { workflow_id: workflowId, enabled }, ctx.user);
    }
    if (check.stepCount > limits.max_steps_per_workflow) await track("workflow_limit_hit", { limit: "steps" }, ctx.user);
  }
  return {
    ...check,
    workflowId,
    enabled,
    version,
    blocked,
    becameOwn: becameOwn ? `This is your own workflow now. It counts as one of your ${limits.max_workflows}.` : null,
  };
}

/** What to throw when switching on one more than the plan allows, after a downgrade. */
export async function onLimitRefusal(ctx: AuthContext, max: number): Promise<ActionError> {
  await track("workflow_limit_hit", { limit: "enabled_workflows" }, ctx.user);
  return new ActionError(`Your plan allows ${max} ${max === 1 ? "workflow" : "workflows"} at a time. Switch another one off first.`);
}

/**
 * Tells the engine a workflow changed, so it drops its cached copy. The
 * database stays the source of truth: without the push the engine's cache
 * expires on its own within a minute, so a failed push never fails the save.
 */
export async function notifyWorkflowChanged(userId: string, workflowId: string): Promise<void> {
  const result = await broadcastToUser(userId, WORKFLOW_MESSAGE_TYPES.changed, { workflowId }, { wsServerUrl: env.WS_SERVER_URL });
  if (!result.ok && (result.reason === "network" || result.reason === "signing")) {
    reportError(result.error, "workflows.notify-changed", { workflowId });
  }
}

/** Asks the engine to run a workflow now, for "Try it" and "Replay this event". */
export async function requestTestRun(userId: string, message: WorkflowTestMessage): Promise<void> {
  const result = await broadcastToUser(userId, WORKFLOW_MESSAGE_TYPES.test, message, { wsServerUrl: env.WS_SERVER_URL });
  if (!result.ok) {
    if (result.reason === "network" || result.reason === "signing") {
      reportError(result.error, "workflows.request-test-run", { workflowId: message.workflowId });
    }
    throw new ActionError("Couldn't reach the workflow runner. Try again in a minute.");
  }
}
