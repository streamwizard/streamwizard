import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages, POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";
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

/**
 * All of a user's open waits, not yet expired, that an event of this type from
 * this person can end: the ones for anyone, and the ones for them. `personId`
 * is null for an event without a person (an anonymous cheer).
 */
export async function listOpenWorkflowWaits(
  client: DBClient,
  userId: string,
  topic: string,
  personId: string | null,
): Promise<{ id: string; match: Json }[]> {
  const forAnyone = "match->>personId.is.null";
  // JSON.stringify quotes the id the way a filter value is quoted.
  const people = personId === null ? forAnyone : `${forAnyone},match->>personId.eq.${JSON.stringify(personId)}`;
  const openAt = new Date().toISOString();
  // Each page starts after the last id of the one before, not at an offset: a
  // wait claimed between two pages would shift the rest and hide one.
  let lastId = "00000000-0000-0000-0000-000000000000";
  return fetchAllPages(async () => {
    const { data, error } = await client
      .from("workflow_waits")
      .select("id, match")
      .eq("user_id", userId)
      .eq("topic", topic)
      .is("consumed_at", null)
      .gt("expires_at", openAt)
      .or(people)
      .gt("id", lastId)
      .order("id")
      .limit(POSTGREST_MAX_ROWS);
    if (error) throw new Error(`Couldn't load workflow waits: ${error.message}`);
    lastId = data.at(-1)?.id ?? lastId;
    return { data, error };
  });
}

/**
 * Whose wait this is and whether the run still waits, or null when there is none
 * for this topic. One that is over is known for another day.
 */
export async function getWorkflowWaitUser(client: DBClient, waitId: string, topic: string): Promise<{ userId: string; open: boolean } | null> {
  const { data, error } = await client.from("workflow_waits").select("user_id, consumed_at, expires_at").eq("id", waitId).eq("topic", topic).maybeSingle();
  if (error) throw new Error(`Couldn't load workflow wait: ${error.message}`);
  return data && { userId: data.user_id, open: data.consumed_at === null && Date.parse(data.expires_at) > Date.now() };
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
