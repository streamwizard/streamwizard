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

/** `result`: what to say about it in chat. */
export type EditResult = { done: boolean; result: string };

/**
 * `add !name text`, `edit !name text` and `remove !name`, as somebody types it
 * after `!cmd` in chat. It only makes text commands that everyone can use, and
 * never touches a ready-made command, a workflow or who can use one. The bots
 * read the commands again within a minute.
 */
export type EditCommands = (userId: string, text: string) => Promise<EditResult>;

const HOW = "Type add !name what it says, edit !name what it says, or remove !name.";
const no = (result: string): EditResult => ({ done: false, result });
const yes = (result: string): EditResult => ({ done: true, result: `${result} Chat sees it within a minute.` });

export function createEditCommands(client: SupabaseClient<Database>): EditCommands {
  async function add(userId: string, name: string, answer: string): Promise<EditResult> {
    const parsed = CommandSchema.safeParse({ names: [name], answer });
    if (!parsed.success) return no(parsed.error.issues[0]?.message ?? HOW);
    const [rows, workflows] = await Promise.all([listChatCommands(client, userId), listWorkflowCommandRows(client, userId)]);
    // The database's own limit isn't for a service.
    if (rows.length >= COMMAND_LIMITS.commands) return no(`You have ${COMMAND_LIMITS.commands} commands, and that's the most there can be.`);
    if (workflows.some((workflow) => workflowCommandName(workflow) === name)) return no(`A workflow already uses !${name}.`);
    const saved = await saveChatCommand(client, userId, null, commandToRow(parsed.data));
    return saved === "taken" ? no(`!${name} is already there. Use edit to change it.`) : yes(`Added !${name}.`);
  }

  return async function edit(userId, text) {
    const [, typedAction = "", typedName = "", rest = ""] = /^(\S+)\s*(\S*)\s*([\s\S]*)$/.exec(text.trim()) ?? [];
    const action = typedAction.toLowerCase();
    if (!["add", "edit", "remove"].includes(action) || !typedName) return no(HOW);
    const named = CommandNameSchema.safeParse(typedName);
    if (!named.success) return no(named.error.issues[0]?.message ?? HOW);
    const name = named.data;
    if (action === "add") return add(userId, name, rest);

    const row = (await listChatCommands(client, userId)).find(({ names }) => names.includes(name));
    if (!row) return no(`There's no !${name}.`);
    if (row.builtin) return no(`!${name} is a ready-made command. Change it on the dashboard.`);
    if (row.starts_workflow) return no(`!${name} starts a workflow. Change it on the dashboard.`);
    if (action === "remove") {
      await deleteChatCommand(client, userId, row.id);
      return yes(`Removed !${name}.`);
    }
    const parsed = CommandSchema.safeParse({ names: [name], answer: rest });
    if (!parsed.success) return no(parsed.error.issues[0]?.message ?? HOW);
    await updateChatCommand(client, userId, row.id, { answer: parsed.data.answer });
    return yes(`Changed !${name}.`);
  };
}
