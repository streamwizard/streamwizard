import "server-only";

import { type ChatCommandRow, deleteChatCommands, listChatCommands } from "@repo/supabase/queries/commands/chat-commands";
import type { AuthContext } from "@/lib/auth";
import { notifyCommandsChanged } from "./notify";

/** The commands that start this workflow. Read them before it is deleted: after that nothing says they were its. */
export const commandsOfWorkflow = async ({ supabase, user }: AuthContext, workflowId: string): Promise<ChatCommandRow[]> =>
  (await listChatCommands(supabase, user.id)).filter((row) => row.workflow_id === workflowId);

/** Deletes these commands, and tells both bots. */
export async function removeCommands({ supabase, user }: AuthContext, rows: readonly ChatCommandRow[]): Promise<void> {
  if (rows.length === 0) return;
  await deleteChatCommands(supabase, user.id, rows.map(({ id }) => id));
  await notifyCommandsChanged(user.id);
}
