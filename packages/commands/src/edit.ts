import type { SupabaseClient } from "@supabase/supabase-js";
import {
  deleteChatCommand,
  listChatCommands,
  listWorkflowCommandRows,
  saveChatCommand,
  updateChatCommand,
} from "@repo/supabase/queries/commands/chat-commands";
import type { Database } from "@repo/supabase/types/supabase";
import { workflowCommandName } from "./match";
import { COMMAND_LIMITS, CommandNameSchema, CommandSchema, commandToRow } from "./schema";

/**
 * `!cmd add !name text`, `!cmd edit !name text` and `!cmd remove !name`: for
 * moderators, from chat. It only makes text commands that everyone can use,
 * and never touches a default command or who can use one.
 */
export type EditCommands = (userId: string, text: string) => Promise<string>;

const HOW = "Type it like this: !cmd add !name what it says. Or use edit or remove.";

export function createEditCommands(client: SupabaseClient<Database>, onChange: (userId: string) => void): EditCommands {
  async function add(userId: string, name: string, answer: string): Promise<string> {
    const parsed = CommandSchema.safeParse({ names: [name], answer });
    if (!parsed.success) return parsed.error.issues[0]?.message ?? HOW;
    const [rows, workflows] = await Promise.all([listChatCommands(client, userId), listWorkflowCommandRows(client, userId)]);
    // The database's own limit isn't for a service.
    if (rows.length >= COMMAND_LIMITS.commands) return `You have ${COMMAND_LIMITS.commands} commands, and that's the most there can be.`;
    if (workflows.some((workflow) => workflowCommandName(workflow) === name)) return `A workflow already uses !${name}.`;
    const saved = await saveChatCommand(client, userId, null, commandToRow(parsed.data));
    return saved === "taken" ? `!${name} is already there. Use !cmd edit to change it.` : `Added !${name}.`;
  }

  return async function edit(userId, text) {
    const [, action = "", typedName = "", rest = ""] = /^(\S+)\s*(\S*)\s*([\s\S]*)$/.exec(text.trim()) ?? [];
    const named = CommandNameSchema.safeParse(typedName);
    if (!["add", "edit", "remove"].includes(action.toLowerCase()) || !typedName) return HOW;
    if (!named.success) return named.error.issues[0]?.message ?? HOW;
    const name = named.data;

    if (action.toLowerCase() === "add") {
      const said = await add(userId, name, rest);
      onChange(userId);
      return said;
    }

    const row = (await listChatCommands(client, userId)).find(({ names }) => names.includes(name));
    if (!row) return `There's no !${name}.`;
    if (row.builtin) return `!${name} is a default command. Change it on the dashboard.`;
    if (action.toLowerCase() === "remove") {
      await deleteChatCommand(client, userId, row.id);
      onChange(userId);
      return `Removed !${name}.`;
    }
    if (row.starts_workflow) return `!${name} starts a workflow. Change it on the dashboard.`;
    const parsed = CommandSchema.safeParse({ names: [name], answer: rest });
    if (!parsed.success) return parsed.error.issues[0]?.message ?? HOW;
    await updateChatCommand(client, userId, row.id, { answer: parsed.data.answer });
    onChange(userId);
    return `Changed !${name}.`;
  };
}
