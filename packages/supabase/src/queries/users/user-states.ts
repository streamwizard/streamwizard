import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * Durable per-user key/value state (see the user_states migration).
 *
 * Keys prefixed `sys.` are server-owned — RLS rejects a user write to them, so
 * only service-role callers (the bot, the rest-api EventSub handlers) may set
 * them. Everything else is the streamer's own.
 */

export interface UserStateRow {
  user_id: string;
  key: string;
  value: unknown;
  updated_at: string;
}

export interface UserStateEntry {
  key: string;
  value: unknown;
}

const TABLE = "user_states";

export async function getUserStates(
  client: DBClient,
  userId: string
): Promise<Record<string, unknown>> {
  const { data, error } = await client
    .from(TABLE)
    .select("key, value")
    .eq("user_id", userId);
  if (error) throw error;

  const out: Record<string, unknown> = {};
  for (const row of (data ?? []) as unknown as UserStateEntry[]) out[row.key] = row.value;
  return out;
}

export async function getUserState(
  client: DBClient,
  userId: string,
  key: string
): Promise<unknown> {
  const { data, error } = await client
    .from(TABLE)
    .select("value")
    .eq("user_id", userId)
    .eq("key", key)
    .maybeSingle();
  if (error) throw error;
  return (data as { value?: unknown } | null)?.value ?? null;
}

export async function setUserState(
  client: DBClient,
  userId: string,
  key: string,
  value: unknown
): Promise<void> {
  await setUserStates(client, userId, [{ key, value }]);
}

/**
 * Upsert several keys at once. Still one statement per row underneath, so no
 * key can clobber another's concurrent write — the batching is about round
 * trips, not atomicity across keys.
 */
export async function setUserStates(
  client: DBClient,
  userId: string,
  entries: UserStateEntry[]
): Promise<void> {
  if (entries.length === 0) return;

  const rows = entries.map((entry) => ({
    user_id: userId,
    key: entry.key,
    value: entry.value as Json,
    updated_at: new Date().toISOString(),
  }));

  const { error } = await client
    .from(TABLE)
    .upsert(rows, { onConflict: "user_id,key" });
  if (error) throw error;
}

export async function deleteUserState(
  client: DBClient,
  userId: string,
  key: string
): Promise<void> {
  const { error } = await client.from(TABLE).delete().eq("user_id", userId).eq("key", key);
  if (error) throw error;
}

// ── Reset definitions and the atomic mutation RPCs ───────────────────────────
// Writes go through database functions rather than table updates: they apply
// the key's reset policy and return the resulting row in one atomic step, so
// two callers racing on the same counter can't lose an increment.

const DEFINITIONS_TABLE = "user_state_definitions";

export interface UserStateOpResult {
  key: string;
  value: unknown;
  updated_at: string | null;
}

export async function applyUserStateOp(
  client: DBClient,
  userId: string,
  key: string,
  op: "get" | "set" | "increment" | "delete",
  value?: unknown,
) {
  return client.rpc("apply_user_state_op", {
    p_user_id: userId,
    p_key: key,
    p_op: op,
    p_value: (value === undefined ? null : value) as Json,
  });
}

/** Applies the 'stream' reset policy to every configured key, returning what changed. */
export async function resetStreamStates(client: DBClient, userId: string) {
  return client.rpc("reset_stream_states", { p_user_id: userId });
}

export async function selectUserStateDefinitions(client: DBClient, userId: string) {
  return client
    .from(DEFINITIONS_TABLE)
    .select("key, reset_policy, reset_value, reset_grace_seconds")
    .eq("user_id", userId);
}

export async function upsertUserStateDefinition(
  client: DBClient,
  definition: {
    user_id: string;
    key: string;
    reset_policy: string;
    reset_value: unknown;
    reset_grace_seconds: number;
  },
) {
  return client
    .from(DEFINITIONS_TABLE)
    .upsert({ ...definition, reset_value: definition.reset_value as Json, updated_at: new Date().toISOString() }, {
      onConflict: "user_id,key",
    });
}
