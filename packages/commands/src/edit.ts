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
import { COMMAND_LIMITS, CommandNameSchema, commandToRow, TypedCommandSchema } from "./schema";

/**
 * `refused`: it can't be a command, or it's a ready-made one or one that
 * starts a workflow. `name` is "!rules", or what was typed when that is no
 * name. `message` is for the history of the workflow.
 */
export type EditResult = { outcome: "done" | "taken" | "missing" | "refused"; name: string; message: string };

/**
 * Adds, changes and removes commands from a workflow, for `!cmd` in chat. It
 * only makes text commands that everyone can use, and never touches a
 * ready-made command, a workflow or who can use one.
 */
export type EditCommands = {
  add(userId: string, name: string, answer: string): Promise<EditResult>;
  edit(userId: string, name: string, answer: string): Promise<EditResult>;
  remove(userId: string, name: string): Promise<EditResult>;
};

const nameFrom = (typed: string) => CommandNameSchema.safeParse(typed).data ?? null;

/** `onChange`: runs after each change, to tell the bot. */
export function createEditCommands(client: SupabaseClient<Database>, onChange: (userId: string) => void): EditCommands {
  /** The text command with this name, or why it stays as it is. */
  async function find(userId: string, typed: string): Promise<{ id: string; name: string } | EditResult> {
    const name = nameFrom(typed);
    const row = name && (await listChatCommands(client, userId)).find(({ names }) => names.includes(name));
    if (!row) return { outcome: "missing", name: name ? `!${name}` : typed, message: `There's no ${name ? `!${name}` : "command with that name"}.` };
    const refused = (what: string): EditResult => ({ outcome: "refused", name: `!${name}`, message: `!${name} ${what}. Change it on the dashboard.` });
    if (row.builtin) return refused("is a ready-made command");
    if (row.starts_workflow) return refused("starts a workflow");
    return { id: row.id, name };
  }

  return {
    async add(userId, typed, answer) {
      const parsed = TypedCommandSchema.safeParse({ names: [typed], answer });
      const name = nameFrom(typed);
      if (!parsed.success || !name) return { outcome: "refused", name: name ? `!${name}` : typed, message: parsed.error?.issues[0]?.message ?? "That can't be a command." };
      const result = (outcome: EditResult["outcome"], message: string): EditResult => ({ outcome, name: `!${name}`, message });
      const [rows, workflows] = await Promise.all([listChatCommands(client, userId), listWorkflowCommandRows(client, userId)]);
      if (workflows.some((workflow) => workflowCommandName(workflow) === name)) return result("taken", `A workflow already uses !${name}.`);
      // The database's own limit isn't for a service.
      if (rows.length >= COMMAND_LIMITS.commands) return result("refused", `You have ${COMMAND_LIMITS.commands} commands, and that's the most there can be.`);
      const saved = await saveChatCommand(client, userId, null, commandToRow(parsed.data));
      if (saved === "taken") return result("taken", `!${name} is already there.`);
      onChange(userId);
      return result("done", `Added !${name}.`);
    },

    async edit(userId, typed, text) {
      const found = await find(userId, typed);
      if ("outcome" in found) return found;
      const name = `!${found.name}`;
      const parsed = TypedCommandSchema.safeParse({ names: [found.name], answer: text });
      if (!parsed.success) return { outcome: "refused", name, message: parsed.error.issues[0]?.message ?? "It can't say that." };
      const changed = await updateChatCommand(client, userId, found.id, { answer: parsed.data.answer });
      if (!changed) return { outcome: "missing", name, message: `There's no ${name}.` };
      onChange(userId);
      return { outcome: "done", name, message: `Changed ${name}.` };
    },

    async remove(userId, typed) {
      const found = await find(userId, typed);
      if ("outcome" in found) return found;
      await deleteChatCommand(client, userId, found.id);
      onChange(userId);
      return { outcome: "done", name: `!${found.name}`, message: `Removed !${found.name}.` };
    },
  };
}
