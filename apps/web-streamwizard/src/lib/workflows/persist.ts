import "server-only";
import type { Json } from "@repo/supabase/types/supabase";
import { reportError } from "@repo/sentry";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { countWorkflows } from "@repo/supabase/queries/workflows/manage";
import { saveWorkflowVersion, WorkflowOnLimitError } from "@repo/supabase/queries/workflows/workflows";
import { broadcastToUser } from "@repo/ws-client";
import type { TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { missingScopesForStep, nodesMissingScopes, scopeSetFor } from "@repo/workflows/catalog/scopes";
import { usedOverlayItems } from "@repo/workflows/definition/overlay-items";
import { DEFINITION_SCHEMA_VERSION } from "@repo/workflows/definition/schema";
import { type ValidationIssue, validateDefinition } from "@repo/workflows/definition/validate";
import { WORKFLOW_MESSAGE_TYPES, type WorkflowTestMessage } from "@repo/workflows/messages";
import { ActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import { loadWorkflowLimits } from "@/lib/workflows/limits";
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
  /** The scope set "Reconnect Twitch" asks for, or null when nothing is missing. */
  reconnect: TwitchScopeFeature | "base" | null;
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
  const [limits, link] = await Promise.all([
    loadWorkflowLimits(ctx.user.id),
    getTwitchLinkByUserId(ctx.supabase, ctx.user.id),
  ]);
  const result = validateDefinition(rawDefinition, {
    maxSteps: limits.max_steps_per_workflow,
    allowedStepTypes: limits.allowed_step_types,
    mediaPrefix: mediaPrefix(ctx.user.id),
  });
  const granted = link?.twitch_scopes ?? null;
  const missingScopeNodes = result.definition ? nodesMissingScopes(result.definition, granted) : [];
  const missing = result.definition
    ? result.definition.nodes.flatMap((node) => missingScopesForStep(node.type, granted))
    : [];
  const check: WorkflowCheck = {
    issues: result.issues,
    missingScopeNodes,
    reconnect: missing.length > 0 ? scopeSetFor(missing) : null,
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
    workflowId: string | null;
    name: string;
    definition: unknown;
    /** Null leaves On/Off as it is. */
    enabled: boolean | null;
    /** The version the edits were made on; null saves over whatever is there. */
    expectedVersion: number | null;
  },
): Promise<SavedWorkflow> {
  const { result, check, limits } = await checkWorkflow(ctx, input.definition);
  if (input.workflowId === null) {
    const count = await countWorkflows(ctx.supabase, ctx.user.id);
    if (count >= limits.max_workflows) {
      throw new ActionError(`You have ${count} of ${limits.max_workflows} workflows. Delete one to make room for a new one.`);
    }
  }
  if (!result.definition || !result.trigger) {
    throw new ActionError(check.issues[0]?.message ?? "Pick what starts this workflow first.");
  }

  const { workflowId, version, enabled } = await saveWorkflowVersion(ctx.supabase, {
    workflowId: input.workflowId,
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
  }).catch((error) => {
    throw error instanceof WorkflowOnLimitError ? new ActionError(onLimitMessage(limits.max_workflows)) : error;
  });
  await notifyWorkflowChanged(ctx.user.id, workflowId);
  return { ...check, workflowId, enabled, version };
}

/** Switching on one more than the plan allows, after a downgrade. */
export function onLimitMessage(max: number): string {
  return `Your plan allows ${max} ${max === 1 ? "workflow" : "workflows"} at a time. Switch another one off first.`;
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
