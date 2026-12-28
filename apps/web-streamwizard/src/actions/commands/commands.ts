"use server";

import { type CommandSettings, commandFromRow, CommandSchema, commandToRow, defaultCommand } from "@repo/commands/schema";
import { type ChatCommandRow, deleteChatCommand, listChatCommands, saveChatCommand } from "@repo/supabase/queries/commands/chat-commands";
import { revalidatePath } from "next/cache";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { isFull } from "@/lib/database-limit";
import { commandIdSchema, saveCommandSchema, switchCommandSchema } from "@/schemas/commands";
import { workflowWithName } from "@/server/commands/names";
import { refreshServersOf } from "@/server/discord/servers/refresh";

/** The commands of the Commands page. The Twitch bot reads them again within a minute, the Discord bot hears it at once. */

type Result = { success: boolean; error: string | null };

const PATH = "/dashboard/commands";
const SIGNED_OUT = "Your session ran out. Refresh the page and sign in again.";
const GONE = "That command doesn't exist any more. Refresh the page.";
const FULL = "You have 100 commands, the most you can have. Delete one to make another.";

function changed(userId: string): Result {
  refreshServersOf(userId, "commands.refresh-discord");
  revalidatePath(PATH);
  return { success: true, error: null };
}

/** Which of these names another command has, also one that is off. */
function takenName(rows: readonly ChatCommandRow[], id: string | null, { names }: CommandSettings): ActionError {
  const others = new Set(rows.filter((row) => row.id !== id).flatMap((row) => row.names));
  const name = names.find((candidate) => others.has(candidate)) ?? names[0];
  return new ActionError(`You already have !${name}. Pick another name, or change that one.`);
}

async function save(ctx: AuthContext, id: string | null, command: CommandSettings): Promise<void> {
  const workflow = command.enabled ? await workflowWithName(ctx, command) : null;
  if (workflow) throw new ActionError(`!${workflow.name} already starts your workflow "${workflow.workflowName}". Pick another name, or switch that workflow off.`);
  const saved = await saveChatCommand(ctx.supabase, ctx.user.id, id, commandToRow(command)).catch((error) => {
    throw isFull(error) ? new ActionError(FULL) : error;
  });
  if (saved === "gone") throw new ActionError(GONE);
  if (saved === "taken") throw takenName(await listChatCommands(ctx.supabase, ctx.user.id), id, command);
}

export async function saveCommand(input: { id: string | null; command: unknown }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = saveCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: zodErrorMessage(parsed.error, "Check the command.") };
  try {
    await save(ctx, parsed.data.id, parsed.data.command);
    return changed(ctx.user.id);
  } catch (error) {
    return { success: false, error: toActionError(error, "commands.save", "Couldn't save that command. Try again in a minute.") };
  }
}

/** The command behind the switch, as it has to be saved. */
async function switched(ctx: AuthContext, input: { id: string; enabled: boolean } | { builtin: Parameters<typeof defaultCommand>[0]; enabled: true }) {
  if ("builtin" in input) {
    const parsed = CommandSchema.safeParse({ ...defaultCommand(input.builtin), enabled: true });
    // One that only works with the streamer's own text, like !socials.
    if (!parsed.success) throw new ActionError(zodErrorMessage(parsed.error, "Check the command."));
    return { id: null, command: parsed.data };
  }
  const row = (await listChatCommands(ctx.supabase, ctx.user.id)).find(({ id }) => id === input.id);
  const command = row && commandFromRow(row);
  if (!command) throw new ActionError(GONE);
  return { id: input.id, command: { ...command, enabled: input.enabled } };
}

/** On or off. Switching on checks the name again: a workflow may have taken it since. */
export async function switchCommand(input: { id: string; enabled: boolean } | { builtin: string; enabled: true }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = switchCommandSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: GONE };
  try {
    const { id, command } = await switched(ctx, parsed.data);
    await save(ctx, id, command);
    return changed(ctx.user.id);
  } catch (error) {
    return { success: false, error: toActionError(error, "commands.switch", "Couldn't switch that command. Try again in a minute.") };
  }
}

/** Deletes a command. A default command goes back to how it started: off. */
export async function deleteCommand(commandId: string): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = commandIdSchema.safeParse(commandId);
  if (!parsed.success) return { success: false, error: GONE };
  try {
    if (!(await deleteChatCommand(ctx.supabase, ctx.user.id, parsed.data))) throw new ActionError(GONE);
    return changed(ctx.user.id);
  } catch (error) {
    return { success: false, error: toActionError(error, "commands.delete", "Couldn't delete that command. Try again in a minute.") };
  }
}
