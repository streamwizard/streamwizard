import "server-only";

import { CommandSchema, type CommandSettings, commandsFromRows, commandToRow, whoFor } from "@repo/commands/schema";
import { type ChatCommandRow, listChatCommands, saveChatCommand } from "@repo/supabase/queries/commands/chat-commands";
import type { TemplateCommand } from "@repo/workflows/templates/templates";
import { ActionError, toActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import { isFull } from "@/lib/database-limit";
import { workflowWithName } from "./names";

export const COMMAND_GONE = "That command doesn't exist any more. Refresh the page.";
const FULL = "You have 100 commands, the most you can have. Delete one to make another.";

/** Which of these names another command has, also one that is off. */
function takenName(rows: readonly ChatCommandRow[], id: string | null, { names }: CommandSettings): ActionError {
  const others = new Set(rows.filter((row) => row.id !== id).flatMap((row) => row.names));
  const name = names.find((candidate) => others.has(candidate)) ?? names[0];
  return new ActionError(`You already have !${name}. Pick another name, or change that one.`);
}

/** Saves a command and gives its id, or throws an ActionError with why it can't be. `id` null makes a new one. */
export async function saveCheckedCommand(ctx: AuthContext, id: string | null, command: CommandSettings): Promise<string> {
  const workflow = command.enabled ? await workflowWithName(ctx, command) : null;
  if (workflow) throw new ActionError(`!${workflow.name} already starts your workflow "${workflow.workflowName}". Pick another name, or switch that workflow off.`);
  const saved = await saveChatCommand(ctx.supabase, ctx.user.id, id, commandToRow(command)).catch((error) => {
    throw isFull(error) ? new ActionError(FULL) : error;
  });
  if (saved === "gone") throw new ActionError(COMMAND_GONE);
  if (saved === "taken") throw takenName(await listChatCommands(ctx.supabase, ctx.user.id), id, command);
  return saved.id;
}

/** The command of a template as it starts: in Twitch chat only. Off while it has no workflow. */
export const templateCommand = ({ name, who, cooldown }: TemplateCommand, workflowId: string | null): CommandSettings =>
  CommandSchema.parse({ names: [name], answer: null, startsWorkflow: true, workflowId, enabled: workflowId !== null, onDiscord: false, ...whoFor(who), cooldown });

/**
 * Makes the command that starts a workflow made from a template. One that is
 * left over from a deleted workflow gets this one, with its own settings.
 * Gives why it couldn't: the workflow is there either way, and the builder
 * offers to make one.
 */
export async function makeTemplateCommand(ctx: AuthContext, workflowId: string, template: TemplateCommand): Promise<string | null> {
  const { name } = template;
  try {
    const commands = commandsFromRows(await listChatCommands(ctx.supabase, ctx.user.id));
    const leftOver = commands.find((command) => command.names.includes(name) && command.startsWorkflow && !command.workflowId);
    const command = leftOver ? { ...leftOver, workflowId, enabled: true } : templateCommand(template, workflowId);
    await saveCheckedCommand(ctx, leftOver?.id ?? null, command);
    return null;
  } catch (error) {
    return toActionError(error, "commands.make-for-template", `Couldn't make !${name}. Make a command for it yourself.`);
  }
}
