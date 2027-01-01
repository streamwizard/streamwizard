import "server-only";

import { workflowCommandName } from "@repo/commands/match";
import { type Command, type CommandSettings, commandsFromRows } from "@repo/commands/schema";
import { listChatCommands, listWorkflowCommandRows } from "@repo/supabase/queries/commands/chat-commands";
import type { AuthContext } from "@/lib/auth";

// A name starts one thing: a command, or a workflow. Checked when either goes
// on, so chat never gets two answers.

const DISCORD_COMMAND = "discord.command_used";

/** A workflow that has the command in its own trigger. */
export type WorkflowCommand = { workflowId: string; workflowName: string; enabled: boolean; name: string; platform: "twitch" | "discord" };

export async function listWorkflowCommands({ supabase, user }: Pick<AuthContext, "supabase" | "user">, options?: { alsoOff: boolean }): Promise<WorkflowCommand[]> {
  return (await listWorkflowCommandRows(supabase, user.id, options)).flatMap((row) => {
    const name = workflowCommandName(row);
    return name === null
      ? []
      : { workflowId: row.workflowId, workflowName: row.name, enabled: row.enabled, name, platform: row.triggerType === DISCORD_COMMAND ? ("discord" as const) : ("twitch" as const) };
  });
}

/**
 * Whether a command is on the Commands page. One whose workflow starts with
 * something else now is not. It is kept, so it is back as it was when its
 * workflow starts with it again.
 */
export const isShown = ({ workflow }: Pick<Command, "workflow">): boolean => workflow?.state !== "other_trigger";

/** What people type to start each workflow, like "!death", by the workflow's id. */
export async function commandsByWorkflow({ supabase, user }: Pick<AuthContext, "supabase" | "user">): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const { workflowId, names } of commandsFromRows(await listChatCommands(supabase, user.id)).filter(isShown)) {
    if (!workflowId) continue;
    const others = found.get(workflowId);
    found.set(workflowId, `${others ? `${others} or ` : ""}!${names[0]}`);
  }
  return found;
}

type Named = Pick<CommandSettings, "names" | "onTwitch" | "onDiscord">;

/** Whether this command and this workflow would both answer. In Discord a workflow only has the "/", which is a command's first name. */
const clashes = (command: Named, workflow: Pick<WorkflowCommand, "name" | "platform">): boolean =>
  workflow.platform === "twitch" ? command.onTwitch && command.names.includes(workflow.name) : command.onDiscord && command.names[0] === workflow.name;

/** The workflow that is on and already starts with one of these names, or null. */
export async function workflowWithName(ctx: AuthContext, command: Named): Promise<WorkflowCommand | null> {
  return (await listWorkflowCommands(ctx)).find((workflow) => clashes(command, workflow)) ?? null;
}

/** Why a workflow can't be on with this trigger, in one sentence, or null when it can. */
export async function commandWithNameOf(ctx: AuthContext, trigger: { type: string; config: unknown }): Promise<string | null> {
  const name = workflowCommandName({ triggerType: trigger.type, config: trigger.config });
  if (name === null) return null;
  const platform = trigger.type === DISCORD_COMMAND ? "discord" : "twitch";
  const commands = commandsFromRows(await listChatCommands(ctx.supabase, ctx.user.id));
  // One that starts a workflow keeps its name while that is off, so it can go on again. Not when something else starts it now.
  const taken = commands.filter(isShown).some((command) => (command.enabled || command.startsWorkflow) && clashes(command, { name, platform }));
  return taken ? `${platform === "discord" ? "/" : "!"}${name} is already on your Commands page. Change it there, or pick another name.` : null;
}
