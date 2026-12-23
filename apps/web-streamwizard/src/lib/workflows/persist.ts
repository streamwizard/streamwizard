import "server-only";
import type { Json } from "@repo/supabase/types/supabase";
import type { WorkflowOrigin } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { countWorkflows } from "@repo/supabase/queries/workflows/manage";
import { saveWorkflowVersion, WorkflowOnLimitError } from "@repo/supabase/queries/workflows/workflows";
import { broadcastToUser } from "@repo/ws-client";
import { nodesMissingScopes } from "@repo/workflows/catalog/scopes";
import { usedStepTypes } from "@repo/workflows/definition/graph";
import { usedOverlayItems } from "@repo/workflows/definition/overlay-items";
import { DEFINITION_SCHEMA_VERSION } from "@repo/workflows/definition/schema";
import { type ValidationIssue, validateDefinition } from "@repo/workflows/definition/validate";
import { WORKFLOW_MESSAGE_TYPES, type WorkflowTestMessage } from "@repo/workflows/messages";
import { ActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import { track } from "@/lib/tracking/track";
import { loadStepProducts, loadWorkflowLimits } from "@/lib/workflows/limits";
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
  /** Nodes whose Twitch permission is missing ("Reconnect Twitch"). */
  missingScopeNodes: string[];
  stepCount: number;
  maxSteps: number;
};

export type SavedWorkflow = WorkflowCheck & { workflowId: string; enabled: boolean; version: number };

/**
 * Where a workflow's pictures must live: the user's own folder on the media
 * CDN (the media library's keys are assets/<userId>/<assetId>/<file>). With
 * no CDN set up there can be no pictures, so nothing matches.
 */
function mediaPrefix(userId: string): string {
  const base = env.NEXT_PUBLIC_ASSET_CDN_URL?.replace(/\/$/, "");
  return base ? `${base}/assets/${userId}/` : "media-not-configured:";
}

/** Checks a definition against the user's plan and their Twitch permissions. */
export async function checkWorkflow(ctx: AuthContext, rawDefinition: unknown) {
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
  });
  const granted = link?.twitch_scopes ?? null;
  const missingScopeNodes = result.definition ? nodesMissingScopes(result.definition, granted) : [];
  const check: WorkflowCheck = {
    issues: result.issues,
    missingScopeNodes,
    stepCount: result.stepCount,
    maxSteps: limits.max_steps_per_workflow,
  };
  return { result, check, limits };
}

/** Whether a checked workflow may be switched on, and if not, why in one sentence. */
export function blockedReason(check: WorkflowCheck): string | null {
  if (check.issues.length > 0) return check.issues[0]?.message ?? "Finish the steps marked in red first.";
  if (check.missingScopeNodes.length > 0) return "Reconnect Twitch so every step can run, then switch it on.";
  return null;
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
  const { result, check, limits } = await checkWorkflow(ctx, input.definition);
  const existingId = "workflowId" in input.target ? input.target.workflowId : null;
  let count = 0;
  if (existingId === null) {
    count = await countWorkflows(ctx.supabase, ctx.user.id);
    if (count >= limits.max_workflows) {
      await track("workflow_limit_hit", { limit: "workflows" }, ctx.user);
      throw new ActionError(`You have ${count} of ${limits.max_workflows} workflows. Delete one to make room for a new one.`);
    }
  }
  if (!result.definition || !result.trigger) {
    throw new ActionError(check.issues[0]?.message ?? "Pick what starts this workflow first.");
  }

  const { workflowId, version, enabled } = await saveWorkflowVersion(ctx.supabase, {
    workflowId: existingId,
    name: input.name,
    enabled: blockedReason(check) === null ? input.enabled : false,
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
  }).catch(async (error) => {
    throw error instanceof WorkflowOnLimitError ? await onLimitRefusal(ctx, limits.max_workflows) : error;
  });
  await notifyWorkflowChanged(ctx.user.id, workflowId);

  const trigger = result.trigger.type;
  if ("source" in input.target) {
    await track("workflow_created", { workflow_id: workflowId, trigger, workflow_count: count + 1, workflow_limit: limits.max_workflows, ...input.target }, ctx.user);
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
  return { ...check, workflowId, enabled, version };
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
