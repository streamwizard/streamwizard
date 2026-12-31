import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages, POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";
import type { Database, Json } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** A switched-on workflow of any account, with what starts it. */
export type LiveWorkflowTrigger = {
  workflowId: string;
  userId: string;
  triggerType: string;
  config: Json;
  /** When the workflow was made. */
  createdAt: string;
  /** When it was last switched on or changed. */
  changedAt: string;
};

/**
 * Every switched-on workflow that starts on one of these events, of all
 * accounts together. For a service that hears about everybody's events and
 * keeps this list in memory. Service role: it reads all users.
 */
export async function listLiveTriggers(client: DBClient, eventTypes: readonly string[]): Promise<LiveWorkflowTrigger[]> {
  // Each page starts after the last id of the one before, not at an offset: a
  // workflow switched off between two pages would shift the rest and hide one.
  let lastId = "00000000-0000-0000-0000-000000000000";
  const rows = await fetchAllPages(async () => {
    const { data, error } = await client
      .from("workflow_triggers")
      .select("workflow_id, user_id, trigger_type, config, workflows!inner(enabled, created_at, updated_at)")
      .in("event_type", [...eventTypes])
      .eq("workflows.enabled", true)
      .gt("workflow_id", lastId)
      .order("workflow_id")
      .limit(POSTGREST_MAX_ROWS);
    if (error) throw new Error(`Couldn't load the live workflows: ${error.message}`);
    lastId = data.at(-1)?.workflow_id ?? lastId;
    return { data, error };
  });
  return rows.map((row) => ({
    workflowId: row.workflow_id,
    userId: row.user_id,
    triggerType: row.trigger_type,
    config: row.config,
    createdAt: row.workflows.created_at,
    changedAt: row.workflows.updated_at,
  }));
}

/** The steps of these workflows as they run now, as raw jsonb. Service role: they can be of any account. */
export async function listLiveDefinitions(client: DBClient, workflowIds: readonly string[]): Promise<Json[]> {
  const { data, error } = await client
    .from("workflows")
    .select("live:workflow_revisions!workflows_current_revision_fkey(definition)")
    .in("id", [...workflowIds]);
  if (error) throw new Error(`Couldn't load the steps of live workflows: ${error.message}`);
  return data.flatMap(({ live }) => (live ? [live.definition] : []));
}
