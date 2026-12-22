import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * "Wait for something to happen": one row per waiting run (engine only,
 * service role). The engine decides in Redis who moves the run on, the event
 * or the timeout, and closes the row here (consumed_at) after that.
 */

/** Saves a wait under a caller-chosen id; saving the same id again (a retried step) changes nothing. */
export async function createWorkflowWait(
  client: DBClient,
  wait: { id: string; runId: string; userId: string; nodeId: string; topic: string; match: Json; expiresAt: string },
): Promise<void> {
  const { error } = await client.from("workflow_waits").upsert(
    { id: wait.id, run_id: wait.runId, user_id: wait.userId, node_id: wait.nodeId, topic: wait.topic, match: wait.match, expires_at: wait.expiresAt },
    { onConflict: "id", ignoreDuplicates: true },
  );
  if (error) throw new Error(`Couldn't save workflow wait: ${error.message}`);
}

/** A user's open waits for one event type, not yet expired. */
export async function listOpenWorkflowWaits(client: DBClient, userId: string, topic: string): Promise<{ id: string; match: Json }[]> {
  const { data, error } = await client
    .from("workflow_waits")
    .select("id, match")
    .eq("user_id", userId)
    .eq("topic", topic)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .limit(200);
  if (error) throw new Error(`Couldn't load workflow waits: ${error.message}`);
  return data;
}

/** Closes a wait. True for the one caller that closed it, false when it was closed already. */
export async function consumeWorkflowWait(client: DBClient, waitId: string): Promise<boolean> {
  const { data, error } = await client
    .from("workflow_waits")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", waitId)
    .is("consumed_at", null)
    .select("id");
  if (error) throw new Error(`Couldn't close workflow wait: ${error.message}`);
  return data.length > 0;
}
