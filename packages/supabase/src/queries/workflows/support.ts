import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * Reads for the web-admin support view of one streamer's workflow runs. They
 * run on the service client, so the user id filter is what scopes them.
 */

export const WORKFLOW_SUPPORT_RUN_COLUMNS =
  "id, workflow_id, version, status, error, is_test, chain_depth, started_at, finished_at, trigger_event, workflows(name), workflow_run_steps(seq, node_id, step_type, outcome, message, detail, at)";

export type SupportRunFilter = { failedOnly: boolean; limit: number };

/** A streamer's newest runs across all their workflows, each with its full step log. */
export async function listRunsForSupport(client: DBClient, userId: string, filter: SupportRunFilter) {
  let query = client
    .from("workflow_runs")
    .select(WORKFLOW_SUPPORT_RUN_COLUMNS)
    .eq("user_id", userId)
    .order("started_at", { ascending: false })
    .order("seq", { referencedTable: "workflow_run_steps", ascending: true })
    .limit(Math.min(Math.max(filter.limit, 1), 200));
  if (filter.failedOnly) query = query.eq("status", "failed");
  const { data, error } = await query;
  if (error) throw new Error(`Couldn't load workflow runs: ${error.message}`);
  return data;
}

export type SupportRun = Awaited<ReturnType<typeof listRunsForSupport>>[number];
