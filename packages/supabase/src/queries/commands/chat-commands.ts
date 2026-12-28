import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
type Tables = Database["public"]["Tables"];

/**
 * Commands of a streamer, for Twitch chat and their Discord servers. A row
 * holds settings as jsonb; read and make them with @repo/commands/schema.
 */
export type ChatCommandRow = Tables["chat_commands"]["Row"] & {
  /** The workflow it starts, and what that one starts with now. */
  workflow: { name: string; enabled: boolean; triggerType: string | null } | null;
};
export type ChatCommandValues = Omit<Tables["chat_commands"]["Insert"], "id" | "user_id" | "created_at" | "updated_at">;

/** Oldest first: with more slash commands than the plan allows, the oldest ones count. */
export async function listChatCommands(client: DBClient, userId: string): Promise<ChatCommandRow[]> {
  const { data, error } = await client
    .from("chat_commands")
    .select("*, workflow:workflows(name, enabled, workflow_triggers(trigger_type))")
    .eq("user_id", userId)
    .order("created_at")
    .order("id");
  if (error) throw error;
  return data.map(({ workflow, ...row }) => ({
    ...row,
    workflow: workflow && { name: workflow.name, enabled: workflow.enabled, triggerType: workflow.workflow_triggers?.trigger_type ?? null },
  }));
}

/** "taken": another command of this account has one of the names, or it is a default command that is there already. */
export type SavedChatCommand = { id: string } | "taken" | "gone";

/** Makes a command, or changes the one with this id. Throws when the account has its maximum. */
export async function saveChatCommand(
  client: DBClient,
  userId: string,
  id: string | null,
  values: ChatCommandValues,
): Promise<SavedChatCommand> {
  const { data, error } = id
    ? await client.from("chat_commands").update(values).eq("user_id", userId).eq("id", id).select("id").maybeSingle()
    : await client.from("chat_commands").insert({ ...values, user_id: userId }).select("id").single();
  if (error?.code === "23505") return "taken";
  if (error) throw error;
  return data ?? "gone";
}

/** Changes some of a command's settings. False when it isn't there. */
export async function updateChatCommand(
  client: DBClient,
  userId: string,
  id: string,
  values: Partial<ChatCommandValues>,
): Promise<boolean> {
  const { data, error } = await client.from("chat_commands").update(values).eq("user_id", userId).eq("id", id).select("id");
  if (error) throw error;
  return data.length > 0;
}

/** False when it wasn't there. */
export async function deleteChatCommand(client: DBClient, userId: string, id: string): Promise<boolean> {
  const { data, error } = await client.from("chat_commands").delete().eq("user_id", userId).eq("id", id).select("id");
  if (error) throw error;
  return data.length > 0;
}

/** A switched-on workflow that starts with a command. */
export type WorkflowCommandRow = { workflowId: string; name: string; triggerType: string; config: unknown };

/** The switched-on workflows of an account that a chat message or a slash command starts. */
export async function listWorkflowCommandRows(client: DBClient, userId: string): Promise<WorkflowCommandRow[]> {
  const { data, error } = await client
    .from("workflow_triggers")
    .select("workflow_id, trigger_type, config, workflows!inner(name, enabled)")
    .eq("user_id", userId)
    .in("trigger_type", ["twitch.chat_message", "discord.command_used"])
    .eq("workflows.enabled", true)
    .limit(200);
  if (error) throw error;
  return data.map((row) => ({ workflowId: row.workflow_id, name: row.workflows.name, triggerType: row.trigger_type, config: row.config }));
}

/** The names of the commands that start this workflow, oldest first. Also the ones that are off. */
export async function listCommandsStarting(client: DBClient, userId: string, workflowId: string): Promise<string[]> {
  const { data, error } = await client
    .from("chat_commands")
    .select("names")
    .eq("user_id", userId)
    .eq("workflow_id", workflowId)
    .order("created_at")
    .limit(100);
  if (error) throw error;
  return data.flatMap(({ names }) => names[0] ?? []);
}

/** A workflow a command can start: one with the trigger for it, on or off. */
export type CommandWorkflow = { id: string; name: string; enabled: boolean };

export async function listCommandWorkflows(client: DBClient, userId: string): Promise<CommandWorkflow[]> {
  const { data, error } = await client
    .from("workflows")
    .select("id, name, enabled, workflow_triggers!inner()")
    .eq("user_id", userId)
    .eq("workflow_triggers.event_type", "command.used")
    .order("name")
    .limit(200);
  if (error) throw error;
  return data.map(({ id, name, enabled }) => ({ id, name, enabled }));
}
