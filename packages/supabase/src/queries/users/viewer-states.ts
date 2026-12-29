import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * Viewer values (see the viewer_states migration): one value per viewer for a
 * key the streamer defined. Writes go through apply_viewer_state_op (service
 * role only); owners read their rows under RLS.
 */

export type ViewerValueType = "number" | "text" | "boolean";
export type ViewerResetPolicy = "never" | "stream";

export interface ViewerStateDefinitionRow {
  key: string;
  label: string;
  value_type: ViewerValueType;
  default_value: unknown;
  reset_policy: ViewerResetPolicy;
  /** False: a number stops at 0. */
  allow_negative: boolean;
}

export interface ViewerStateOpResult {
  key: string;
  viewer_id: string;
  viewer_name: string | null;
  value: unknown;
  exists: boolean;
  updated_at: string | null;
}

export interface ViewerStateRow {
  viewer_id: string;
  viewer_name: string | null;
  value: unknown;
  updated_at: string;
}

export interface TopViewerRow {
  viewer_id: string;
  viewer_name: string | null;
  value: number;
}

const DEFINITION_COLUMNS = "key, label, value_type, default_value, reset_policy, allow_negative";

export async function selectViewerStateDefinitions(client: DBClient, userId: string): Promise<ViewerStateDefinitionRow[]> {
  const { data, error } = await client.from("viewer_state_definitions").select(DEFINITION_COLUMNS).eq("user_id", userId).order("key");
  if (error) throw error;
  return data as ViewerStateDefinitionRow[];
}

export async function selectViewerStateDefinition(
  client: DBClient,
  userId: string,
  key: string,
): Promise<ViewerStateDefinitionRow | null> {
  const { data, error } = await client
    .from("viewer_state_definitions")
    .select(DEFINITION_COLUMNS)
    .eq("user_id", userId)
    .eq("key", key)
    .maybeSingle();
  if (error) throw error;
  return data as ViewerStateDefinitionRow | null;
}

/** Makes a key. One that's already there is left exactly as it is; false then. */
export async function createViewerStateDefinition(
  client: DBClient,
  userId: string,
  definition: ViewerStateDefinitionRow,
): Promise<boolean> {
  const { data, error } = await client
    .from("viewer_state_definitions")
    .upsert({ ...definition, default_value: definition.default_value as Json, user_id: userId }, { onConflict: "user_id,key", ignoreDuplicates: true })
    .select("key");
  if (error) throw error;
  return data.length > 0;
}

/** Changes a key's settings: when it starts over, or if it can go below 0. False when the key isn't there. */
export async function updateViewerStateDefinition(
  client: DBClient,
  userId: string,
  key: string,
  settings: Partial<Pick<ViewerStateDefinitionRow, "reset_policy" | "allow_negative">>,
): Promise<boolean> {
  const { data, error } = await client
    .from("viewer_state_definitions")
    .update(settings)
    .eq("user_id", userId)
    .eq("key", key)
    .select("key");
  if (error) throw error;
  return data.length > 0;
}

/**
 * Puts every viewer who is below 0 for this key back at 0. Service role only,
 * like every write to viewer values. Not pushed live, and updated_at stays:
 * nobody changed these viewers, so they keep their place and purge date.
 */
export async function raiseNegativeViewerStates(client: DBClient, userId: string, key: string): Promise<void> {
  const { error } = await client
    .from("viewer_states")
    .update({ value: 0 })
    .eq("user_id", userId)
    .eq("key", key)
    .lt("num_value", 0);
  if (error) throw error;
}

/** Deletes the key and, through the foreign key, every viewer's value for it. */
export async function deleteViewerStateDefinition(client: DBClient, userId: string, key: string): Promise<void> {
  const { error } = await client.from("viewer_state_definitions").delete().eq("user_id", userId).eq("key", key);
  if (error) throw error;
}

export async function applyViewerStateOp(
  client: DBClient,
  args: {
    userId: string;
    key: string;
    viewerId: string;
    op: "get" | "set" | "increment" | "toggle" | "delete";
    value?: unknown;
    viewerName?: string | null;
    opId?: string;
  },
): Promise<ViewerStateOpResult> {
  const { data, error } = await client.rpc("apply_viewer_state_op", {
    p_user_id: args.userId,
    p_key: args.key,
    p_viewer_id: args.viewerId,
    p_op: args.op,
    p_value: args.value as Json | undefined,
    p_viewer_name: args.viewerName ?? undefined,
    p_op_id: args.opId,
  });
  if (error) throw error;
  return data as unknown as ViewerStateOpResult;
}

export async function topViewerStates(client: DBClient, userId: string, key: string, limit: number): Promise<TopViewerRow[]> {
  const { data, error } = await client.rpc("top_viewer_states", { p_user_id: userId, p_key: key, p_limit: limit });
  if (error) throw error;
  return data.map((row) => ({ ...row, value: Number(row.value) }));
}

/** One page of a key's values, newest first; `search` matches the start of a viewer's name. */
export async function selectViewerStates(
  client: DBClient,
  userId: string,
  key: string,
  options: { search?: string; limit: number },
): Promise<ViewerStateRow[]> {
  let query = client
    .from("viewer_states")
    .select("viewer_id, viewer_name, value, updated_at")
    .eq("user_id", userId)
    .eq("key", key)
    .order("updated_at", { ascending: false })
    .limit(options.limit);
  if (options.search) query = query.ilike("viewer_name", `${options.search.replace(/[%_\\]/g, "\\$&")}%`);
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

/** Clears viewer values nobody touched for a year (the workflow engine's daily maintenance). */
export async function purgeStaleViewerStates(client: DBClient): Promise<number> {
  const { data, error } = await client.rpc("purge_stale_viewer_states");
  if (error) throw error;
  return data;
}
