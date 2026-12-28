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
 * Adds, changes and removes commands from a workflow, for `!cmd` in chat. It
 * only makes text commands that everyone can use, and never touches a
 * ready-made command, a workflow or who can use one. The bots read the
 * commands again within a minute.
 */
export type EditCommands = {
  add(userId: string, name: string, answer: string): Promise<EditResult>;
  edit(userId: string, name: string, answer: string): Promise<EditResult>;
  remove(userId: string, name: string): Promise<EditResult>;
};

const no = (result: string): EditResult => ({ done: false, result });
const yes = (result: string): EditResult => ({ done: true, result: `${result} Chat sees it within a minute.` });

const nameProblem = (name: string) => CommandNameSchema.safeParse(name).error?.issues[0]?.message ?? null;

export function createEditCommands(client: SupabaseClient<Database>): EditCommands {
  /** The text command with this name, or why it stays as it is. */
  async function find(userId: string, typed: string): Promise<{ id: string; name: string } | EditResult> {
    const problem = nameProblem(typed);
    if (problem) return no(problem);
    const name = CommandNameSchema.parse(typed);
    const row = (await listChatCommands(client, userId)).find(({ names }) => names.includes(name));
    if (!row) return no(`There's no !${name}.`);
    if (row.builtin) return no(`!${name} is a ready-made command. Change it on the dashboard.`);
    if (row.starts_workflow) return no(`!${name} starts a workflow. Change it on the dashboard.`);
    return { id: row.id, name };
  }

  return {
    async add(userId, typed, answer) {
      // Its own message first: without a name there is no text either.
      const problem = nameProblem(typed);
      if (problem) return no(problem);
      const parsed = CommandSchema.safeParse({ names: [typed], answer });
      if (!parsed.success) return no(parsed.error.issues[0]?.message ?? "That can't be a command.");
      const [name = ""] = parsed.data.names;
      const [rows, workflows] = await Promise.all([listChatCommands(client, userId), listWorkflowCommandRows(client, userId)]);
      // The database's own limit isn't for a service.
      if (rows.length >= COMMAND_LIMITS.commands) return no(`You have ${COMMAND_LIMITS.commands} commands, and that's the most there can be.`);
      if (workflows.some((workflow) => workflowCommandName(workflow) === name)) return no(`A workflow already uses !${name}.`);
      const saved = await saveChatCommand(client, userId, null, commandToRow(parsed.data));
      return saved === "taken" ? no(`!${name} is already there.`) : yes(`Added !${name}.`);
    },

    async edit(userId, typed, text) {
      const found = await find(userId, typed);
      if ("done" in found) return found;
      const parsed = CommandSchema.safeParse({ names: [found.name], answer: text });
      if (!parsed.success) return no(parsed.error.issues[0]?.message ?? "It can't say that.");
      const changed = await updateChatCommand(client, userId, found.id, { answer: parsed.data.answer });
      return changed ? yes(`Changed !${found.name}.`) : no(`There's no !${found.name}.`);
    },

    async remove(userId, typed) {
      const found = await find(userId, typed);
      if ("done" in found) return found;
      await deleteChatCommand(client, userId, found.id);
      return yes(`Removed !${found.name}.`);
    },
  };
}
