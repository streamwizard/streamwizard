import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages, POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type WorkflowTrigger = Database["public"]["Tables"]["workflow_triggers"]["Row"];

export type ActiveWorkflowTrigger = Pick<WorkflowTrigger, "workflow_id" | "trigger_type" | "config"> & {
  version: number;
};

/**
 * The switched-on workflows of one user that listen to one neutral event, with
 * the version each would start on. Read by the engine's intake for every
 * matching event (cached there).
 */
export async function listActiveTriggers(
  client: DBClient,
  userId: string,
  eventType: string,
): Promise<ActiveWorkflowTrigger[]> {
  const { data, error } = await client
    .from("workflow_triggers")
    .select("workflow_id, trigger_type, config, workflows!inner(enabled, current_version)")
    .eq("user_id", userId)
    .eq("event_type", eventType)
    .eq("workflows.enabled", true)
    .limit(200);
  if (error) throw new Error(`Couldn't load workflow triggers: ${error.message}`);
  return data.flatMap((row) =>
    row.workflows.current_version === null
      ? []
      : [{ workflow_id: row.workflow_id, trigger_type: row.trigger_type, config: row.config, version: row.workflows.current_version }],
  );
}

/**
 * One workflow's trigger for a "Try it" or replay run, switched on or not,
 * on its current version. Null when the workflow isn't this user's, has no
 * saved version, or has no trigger yet.
 */
export async function getWorkflowTriggerForTest(
  client: DBClient,
  userId: string,
  workflowId: string,
): Promise<ActiveWorkflowTrigger | null> {
  const { data, error } = await client
    .from("workflow_triggers")
    .select("workflow_id, trigger_type, config, workflows!inner(user_id, current_version)")
    .eq("workflow_id", workflowId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Couldn't load workflow trigger: ${error.message}`);
  if (!data || data.workflows.user_id !== userId || data.workflows.current_version === null) return null;
  return { workflow_id: data.workflow_id, trigger_type: data.trigger_type, config: data.config, version: data.workflows.current_version };
}

/**
 * The neutral event types one user has a switched-on workflow for: its
 * trigger's, and the ones its steps wait for. The producers read it (cached)
 * to queue only the events some workflow listens to.
 */
export async function listActiveWorkflowEventTypes(client: DBClient, userId: string): Promise<string[]> {
  const { data, error } = await client
    .from("workflow_triggers")
    .select("event_type, listens_to, workflows!inner(enabled)")
    .eq("user_id", userId)
    .eq("workflows.enabled", true)
    .limit(200);
  if (error) throw new Error(`Couldn't load workflow event types: ${error.message}`);
  return [...new Set(data.flatMap((row) => [row.event_type, ...row.listens_to]))];
}

/** A switched-on "On a schedule" workflow, with its owner's Twitch channel (what Twitch steps act on). */
export type ScheduleTrigger = { workflowId: string; userId: string; twitchUserId: string | null; config: unknown };

/** User ids per channel lookup: the ids travel in the request URL, which the API gateway caps at about 8 kB. */
const CHANNEL_LOOKUP_SIZE = 100;

/**
 * Every switched-on workflow that starts on a schedule, for the engine's
 * once-a-minute tick. Service role: it reads all users.
 */
export async function listScheduleTriggers(client: DBClient): Promise<ScheduleTrigger[]> {
  // Each page starts after the last id of the one before, not at an offset: a
  // workflow switched off between two pages would shift the rest and hide one.
  let lastId = "00000000-0000-0000-0000-000000000000";
  const rows = await fetchAllPages(async () => {
    const { data, error } = await client
      .from("workflow_triggers")
      .select("workflow_id, user_id, config, workflows!inner(enabled)")
      .eq("event_type", "schedule.time")
      .eq("workflows.enabled", true)
      .gt("workflow_id", lastId)
      .order("workflow_id")
      .limit(POSTGREST_MAX_ROWS);
    if (error) throw new Error(`Couldn't load workflow schedules: ${error.message}`);
    lastId = data.at(-1)?.workflow_id ?? lastId;
    return { data, error };
  });
  const userIds = [...new Set(rows.map((row) => row.user_id))];
  const channels = new Map<string, string>();
  for (let i = 0; i < userIds.length; i += CHANNEL_LOOKUP_SIZE) {
    const { data: links, error: linkError } = await client
      .from("integrations_twitch")
      .select("user_id, twitch_user_id")
      .in("user_id", userIds.slice(i, i + CHANNEL_LOOKUP_SIZE));
    if (linkError) throw new Error(`Couldn't load Twitch channels for schedules: ${linkError.message}`);
    for (const link of links) channels.set(link.user_id, link.twitch_user_id);
  }
  return rows.map((row) => ({ workflowId: row.workflow_id, userId: row.user_id, twitchUserId: channels.get(row.user_id) ?? null, config: row.config }));
}
