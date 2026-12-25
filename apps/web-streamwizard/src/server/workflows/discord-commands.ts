import "server-only";

import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getDiscordLimitsForUser } from "@repo/supabase/queries/discord/servers/limits";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { listWorkflows } from "@repo/supabase/queries/workflows/manage";
import { getWorkflowTriggerForTest } from "@repo/supabase/queries/workflows/triggers";
import { type AccountCommand, commandProblem } from "@repo/workflows/catalog/discord-command";
import type { ValidatedTrigger, ValidationIssue } from "@repo/workflows/definition/validate";
import { after } from "next/server";
import { ActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import type { CommandUsage } from "@/lib/workflows/discord-choices";
import { discordBot } from "@/server/discord/servers/bot";

const COMMAND_TRIGGER = "discord.command_used";

/** What starts a workflow, as the database keeps it. */
interface StoredTrigger {
  type: string | null;
  config: unknown;
}

/** The slash command a workflow starts with, or null when something else starts it. */
function commandOf({ type, config }: StoredTrigger): AccountCommand | null {
  if (type !== COMMAND_TRIGGER || config === null || typeof config !== "object") return null;
  const { commandName, serverId } = config as Record<string, unknown>;
  if (typeof commandName !== "string") return null;
  return { commandName, serverId: typeof serverId === "string" ? serverId : "" };
}

/** The commands of the account's other workflows that are on, and how many the plan has. One that is off has none in Discord. */
async function commandsNextTo(ctx: AuthContext, workflowId: string): Promise<{ others: AccountCommand[]; max: number }> {
  const [workflows, limits] = await Promise.all([
    listWorkflows(ctx.supabase, ctx.user.id),
    getDiscordLimitsForUser(supabaseAdmin, ctx.user.id),
  ]);
  const others = workflows
    .filter((workflow) => workflow.enabled && workflow.id !== workflowId)
    .flatMap((workflow) => commandOf({ type: workflow.triggerType, config: workflow.triggerConfig }) ?? []);
  return { others, max: limits.max_commands };
}

/** How many slash commands are in use, for the panel of the trigger. Null when we couldn't look: the builder works without it. */
export async function loadCommandUsage(ctx: AuthContext, workflowId: string, products: readonly string[]): Promise<CommandUsage | null> {
  if (!products.includes("discord_bot")) return null;
  try {
    const { others, max } = await commandsNextTo(ctx, workflowId);
    return { others: others.map(({ commandName }) => commandName), max };
  } catch (error) {
    reportError(error, "workflows.discord-command-usage", { userId: ctx.user.id });
    return null;
  }
}

/**
 * Why this workflow's slash command can't be on next to the account's other
 * ones: the name is taken, or the plan's number of commands is full. It only
 * counts while the workflow is on, so an unfinished idea can always be saved.
 */
export async function checkDiscordCommand(ctx: AuthContext, workflowId: string, trigger: ValidatedTrigger | null): Promise<ValidationIssue | null> {
  const command = trigger && commandOf(trigger);
  if (!trigger || !command) return null;
  const { others, max } = await commandsNextTo(ctx, workflowId);
  const problem = commandProblem(command, others, max);
  return problem === null ? null : { code: "invalid_config", nodeId: trigger.nodeId, field: "commandName", message: problem };
}

/** What to throw when another command went on while this one was checked: the usual sentence, from what is on now. */
export async function commandRefusal(ctx: AuthContext, workflowId: string, trigger: ValidatedTrigger | null): Promise<ActionError> {
  const issue = await checkDiscordCommand(ctx, workflowId, trigger);
  return new ActionError(issue?.message ?? "Another slash command of yours changed at the same moment. Try again.");
}

/** What starts a saved workflow now, to tell the bot about it after a change. */
export async function savedTrigger(ctx: AuthContext, workflowId: string): Promise<StoredTrigger> {
  const saved = await getWorkflowTriggerForTest(ctx.supabase, ctx.user.id, workflowId);
  return { type: saved?.trigger_type ?? null, config: saved?.config ?? null };
}

/** The Discord server something has to happen in to start a workflow, "" for each of the streamer's, or null when nothing in Discord starts it. */
function serverOf({ type, config }: StoredTrigger): string | null {
  if (!type?.startsWith("discord.")) return null;
  const { serverId } = (config ?? {}) as Record<string, unknown>;
  return typeof serverId === "string" ? serverId : "";
}

/**
 * Tells the bot that a workflow was saved, switched or deleted that a slash
 * command, a button, a new member or something else in Discord starts. Give the
 * trigger from before the change too: a new command name takes the old one away.
 * The change is saved already and the bot looks by itself every minute, so
 * nothing waits for this or fails on it.
 */
export function refreshDiscordTriggers(userId: string, triggers: readonly StoredTrigger[]): void {
  const places = triggers.map(serverOf).filter((place) => place !== null);
  if (places.length === 0) return;
  after(async () => {
    try {
      const servers = (await listActiveServers(supabaseAdmin, { userId })).map(({ server }) => server.guild_id);
      const changed = servers.filter((id) => places.includes("") || places.includes(id));
      await Promise.all(changed.map((id) => discordBot.refreshServer(id)));
    } catch (error) {
      reportError(error, "workflows.refresh-discord-triggers", { userId });
    }
  });
}
