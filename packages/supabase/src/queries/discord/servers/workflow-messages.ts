import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type DiscordWorkflowMessage = Database["public"]["Tables"]["discord_workflow_messages"]["Row"];

// The messages a workflow posted in a streamer's server. A workflow may only
// change or delete one that is in here under its own id. Kept for 90 days.

export interface WorkflowMessageInput {
  guildId: string;
  channelId: string;
  messageId: string;
  workflowId: string;
  userId: string;
}

export async function recordWorkflowMessage(client: DBClient, message: WorkflowMessageInput): Promise<void> {
  const { error } = await client.from("discord_workflow_messages").upsert(
    {
      guild_id: message.guildId,
      channel_id: message.channelId,
      message_id: message.messageId,
      workflow_id: message.workflowId,
      user_id: message.userId,
    },
    { onConflict: "channel_id,message_id", ignoreDuplicates: true },
  );
  if (error) throw error;
}

/**
 * A message this workflow posted, with the server and the channel it is in.
 * Null for every other message id, whoever's it is. Use the ids from this row,
 * not the ones the workflow named.
 */
export async function findWorkflowMessage(
  client: DBClient,
  { workflowId, userId, messageId }: Pick<WorkflowMessageInput, "workflowId" | "userId" | "messageId">,
): Promise<DiscordWorkflowMessage | null> {
  const { data, error } = await client
    .from("discord_workflow_messages")
    .select("*")
    .eq("workflow_id", workflowId)
    .eq("user_id", userId)
    .eq("message_id", messageId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** The message is gone from Discord. */
export async function deleteWorkflowMessage(
  client: DBClient,
  { channelId, messageId }: Pick<WorkflowMessageInput, "channelId" | "messageId">,
): Promise<void> {
  const { error } = await client
    .from("discord_workflow_messages")
    .delete()
    .eq("channel_id", channelId)
    .eq("message_id", messageId);
  if (error) throw error;
}
