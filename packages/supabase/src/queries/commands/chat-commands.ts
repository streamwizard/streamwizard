import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
type Tables = Database["public"]["Tables"];

/**
 * Commands of a streamer, for Twitch chat and their Discord servers. A row
 * holds settings as jsonb; read and make them with @repo/commands/schema.
 */
export type ChatCommandRow = Tables["chat_commands"]["Row"] & {
  /** The workflow it starts, what that one starts with now, which ready-made command it was made for, and whether it has a step that answers the command. */
  workflow: { name: string; enabled: boolean; triggerType: string | null; readyMade: string | null; answers: boolean } | null;
};
export type ChatCommandValues = Omit<Tables["chat_commands"]["Insert"], "id" | "user_id" | "created_at" | "updated_at">;

/** The current steps of a workflow, only when "Answer the command" is one of them: a filter on what is embedded leaves the rest empty. */
const ANSWERING = "answering:workflow_revisions!workflows_current_revision_fkey(version)";
const HAS_ANSWER = { nodes: [{ type: "command.answer" }] };

/** Oldest first: with more slash commands than the plan allows, the oldest ones count. */
export async function listChatCommands(client: DBClient, userId: string): Promise<ChatCommandRow[]> {
  const { data, error } = await client
    .from("chat_commands")
    .select(`*, workflow:workflows(name, enabled, ready_made, workflow_triggers(trigger_type), ${ANSWERING})`)
    .contains("workflow.answering.definition", HAS_ANSWER)
    .eq("user_id", userId)
    .order("created_at")
    .order("id");
  if (error) throw error;
  return data.map(({ workflow, ...row }) => ({
    ...row,
    workflow: workflow && {
      name: workflow.name,
      enabled: workflow.enabled,
      triggerType: workflow.workflow_triggers?.trigger_type ?? null,
      readyMade: workflow.ready_made,
      answers: workflow.answering !== null,
    },
  }));
}

/**
 * "taken": another command of this account has one of the names, or it is a ready-made command that is there already.
 * "changed": it isn't the one from `expectedUpdatedAt` any more.
 */
export type SavedChatCommand = { id: string; updatedAt: string } | "taken" | "gone" | "changed";

/**
 * Makes a command, or changes the one with this id. Throws when the account has its maximum.
 * `expectedUpdatedAt`: the `updated_at` these values were made from, exactly as it was read (a Date drops the microseconds). Null saves over anything.
 */
export async function saveChatCommand(
  client: DBClient,
  userId: string,
  id: string | null,
  values: ChatCommandValues,
  expectedUpdatedAt: string | null = null,
): Promise<SavedChatCommand> {
  const which = expectedUpdatedAt ? { user_id: userId, id, updated_at: expectedUpdatedAt } : { user_id: userId, id };
  const { data, error } = id
    ? await client.from("chat_commands").update(values).match(which).select("id, updated_at").maybeSingle()
    : await client.from("chat_commands").insert({ ...values, user_id: userId }).select("id, updated_at").single();
  if (error?.code === "23505") return "taken";
  if (error) throw error;
  if (data) return { id: data.id, updatedAt: data.updated_at };
  return id && expectedUpdatedAt && (await hasChatCommand(client, userId, id)) ? "changed" : "gone";
}

async function hasChatCommand(client: DBClient, userId: string, id: string): Promise<boolean> {
  const { data, error } = await client.from("chat_commands").select("id").eq("user_id", userId).eq("id", id).maybeSingle();
  if (error) throw error;
  return data !== null;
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

/** Several at once. Those that aren't there are skipped. */
export async function deleteChatCommands(client: DBClient, userId: string, ids: string[]): Promise<void> {
  const { error } = await client.from("chat_commands").delete().eq("user_id", userId).in("id", ids);
  if (error) throw error;
}

/** A workflow that has the command in its own trigger. */
export type WorkflowCommandRow = { workflowId: string; name: string; enabled: boolean; triggerType: string; config: unknown };

/** The workflows of an account that a chat message or a slash command starts. `alsoOff`: not only the ones that are on. */
export async function listWorkflowCommandRows(client: DBClient, userId: string, { alsoOff = false } = {}): Promise<WorkflowCommandRow[]> {
  const query = client
    .from("workflow_triggers")
    .select("workflow_id, trigger_type, config, workflows!inner(name, enabled)")
    .eq("user_id", userId)
    .in("trigger_type", ["twitch.chat_message", "discord.command_used"])
    .limit(200);
  const { data, error } = await (alsoOff ? query : query.eq("workflows.enabled", true));
  if (error) throw error;
  return data.map((row) => ({ workflowId: row.workflow_id, name: row.workflows.name, enabled: row.workflows.enabled, triggerType: row.trigger_type, config: row.config }));
}

/** A workflow a command can start: one with the trigger for it, on or off. `answers`: it has a step that answers the command. */
export type CommandWorkflow = { id: string; name: string; enabled: boolean; answers: boolean };

export async function listCommandWorkflows(client: DBClient, userId: string): Promise<CommandWorkflow[]> {
  const { data, error } = await client
    .from("workflows")
    .select(`id, name, enabled, workflow_triggers!inner(), ${ANSWERING}`)
    .contains("answering.definition", HAS_ANSWER)
    .eq("user_id", userId)
    .eq("workflow_triggers.event_type", "command.used")
    .order("name")
    .limit(200);
  if (error) throw error;
  return data.map(({ id, name, enabled, answering }) => ({ id, name, enabled, answers: answering !== null }));
}
