import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type AlertState = Database["public"]["Tables"]["alert_state"]["Row"];
export type AlertStateUpsert = Database["public"]["Tables"]["alert_state"]["Insert"];
export type AlertEventInsert = Database["public"]["Tables"]["alert_events"]["Insert"];
export type AlertEvent = Database["public"]["Tables"]["alert_events"]["Row"];

export async function getAlertStates(client: DBClient, env: string): Promise<AlertState[]> {
  const { data, error } = await client.from("alert_state").select("*").eq("env", env);
  if (error) throw new Error(`Couldn't load alert state for ${env}: ${error.message}`);
  return data;
}

/** Firing, unsilenced states of one env, counted in the database (the admin nav badge). */
export async function countFiringAlertStates(client: DBClient, env: string, now: Date = new Date()): Promise<number> {
  const { count, error } = await client
    .from("alert_state")
    .select("id", { count: "exact", head: true })
    .eq("env", env)
    .eq("status", "firing")
    .or(`silenced_until.is.null,silenced_until.lte.${now.toISOString()}`);
  if (error) throw new Error(`Couldn't count firing alerts for ${env}: ${error.message}`);
  return count ?? 0;
}

/** silencedUntil = null clears the silence. */
export async function silenceAlertState(client: DBClient, stateId: string, silencedUntil: string | null): Promise<void> {
  const { error } = await client
    .from("alert_state")
    .update({ silenced_until: silencedUntil, updated_at: new Date().toISOString() })
    .eq("id", stateId);
  if (error) throw new Error(`Couldn't update silence: ${error.message}`);
}

/**
 * Closes a firing alert by hand, for a machine or service that is gone and will
 * never report good news. Sends no message. A rule that still sees the problem
 * opens a new alert on its next run. An alert that is closed already stays as it is.
 */
export async function closeAlertState(client: DBClient, stateId: string): Promise<void> {
  const { data: state, error } = await client
    .from("alert_state")
    .select("*")
    .eq("id", stateId)
    .eq("status", "firing")
    .maybeSingle();
  if (error) throw new Error(`Couldn't load the alert to close: ${error.message}`);
  if (!state) return;
  const { rule_id, env, entity_id, severity, message } = state;
  await persistAlertTick(client, {
    states: [
      {
        ...state,
        status: "ok",
        severity: null,
        consecutive_breaches: 0,
        first_fired_at: null,
        notify_failed: false,
        last_value: null,
      },
    ],
    events: [{ rule_id, env, entity_id, severity, event_type: "resolved", message: `Closed by hand: ${message ?? rule_id}` }],
    lockName: null,
    owner: "web-admin",
  });
}

// Keyed on (rule_id, env, entity_id) so the engine can write every touched
// state row of a tick in one round trip.
export async function upsertAlertStates(client: DBClient, rows: AlertStateUpsert[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await client.from("alert_state").upsert(rows, { onConflict: "rule_id,env,entity_id" });
  if (error) throw new Error(`Couldn't upsert alert state: ${error.message}`);
}

export async function insertAlertEvents(client: DBClient, rows: AlertEventInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await client.from("alert_events").insert(rows);
  if (error) throw new Error(`Couldn't insert alert events: ${error.message}`);
}

export async function listAlertEvents(
  client: DBClient,
  opts: { env?: string; limit?: number; before?: string; severity?: string; ruleId?: string } = {},
): Promise<AlertEvent[]> {
  let query = client.from("alert_events").select("*").order("created_at", { ascending: false });
  if (opts.env) query = query.eq("env", opts.env);
  if (opts.before) query = query.lt("created_at", opts.before);
  if (opts.severity) query = query.eq("severity", opts.severity);
  if (opts.ruleId) query = query.eq("rule_id", opts.ruleId);
  const { data, error } = await query.limit(opts.limit ?? 100);
  if (error) throw new Error(`Couldn't list alert events: ${error.message}`);
  return data;
}

/**
 * Lease-style overlap guard for the evaluate tick. Returns true when the
 * lease was acquired. A row whose expires_at has passed belonged to a pass
 * that crashed without releasing — it gets stolen rather than blocking
 * alerting forever.
 */
export async function tryAcquireAlertLock(
  client: DBClient,
  name: string,
  ttlSeconds: number,
  owner: string,
): Promise<boolean> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();

  const { error: insertError } = await client
    .from("alert_locks")
    .insert({ name, locked_at: now.toISOString(), expires_at: expiresAt, locked_by: owner });
  if (!insertError) return true;
  // 23505 = someone holds (or held) the lock; anything else is a real failure.
  if (insertError.code !== "23505") {
    throw new Error(`Couldn't acquire alert lock ${name}: ${insertError.message}`);
  }

  const { data, error: stealError } = await client
    .from("alert_locks")
    .update({ locked_at: now.toISOString(), expires_at: expiresAt, locked_by: owner })
    .eq("name", name)
    .lt("expires_at", now.toISOString())
    .select("name");
  if (stealError) throw new Error(`Couldn't steal expired alert lock ${name}: ${stealError.message}`);
  return (data?.length ?? 0) > 0;
}

export async function releaseAlertLock(client: DBClient, name: string, owner: string): Promise<void> {
  const { error } = await client.from("alert_locks").delete().eq("name", name).eq("locked_by", owner);
  if (error) throw new Error(`Couldn't release alert lock ${name}: ${error.message}`);
}

// ── Tick RPCs ────────────────────────────────────────────────────────────────
// The alert-worker's per-tick traffic, folded into two round trips (see the
// 20260816100000_alert_worker_tick_rpcs migration for the full rationale).
// The lock helpers above remain for the web-admin UI and as documentation of
// the lease semantics the snapshot RPC now implements server-side.

/**
 * Lock acquire + every read the engine needs, in one round trip. Returns the
 * raw jsonb payload — the engine validates the shape at its boundary, because
 * a malformed payload silently emptying the registry is the failure mode that
 * would leave the worker looking healthy while alerting on nothing.
 * `lockName: null` skips the overlap lock (ALERT_LOCK_ENABLED=false).
 */
export async function fetchAlertTickSnapshot(
  client: DBClient,
  params: { env: string; lockName: string | null; lockTtlSeconds: number; owner: string },
): Promise<unknown> {
  // Cast: generated types don't know service-only RPCs (same pattern as
  // apply_user_state_op in users/user-states.ts).
  const { data, error } = await client.rpc("alert_worker_tick_snapshot" as never, {
    p_env: params.env,
    p_lock_name: params.lockName,
    p_lock_ttl_seconds: params.lockTtlSeconds,
    p_owner: params.owner,
  } as never);
  if (error) throw new Error(`Couldn't fetch alert tick snapshot: ${error.message}`);
  return data;
}

/** State upsert + event insert + lock release, in one round trip.
 *  `lockName: null` means there is no lease to release. */
export async function persistAlertTick(
  client: DBClient,
  params: {
    states: AlertStateUpsert[];
    events: AlertEventInsert[];
    lockName: string | null;
    owner: string;
  },
): Promise<void> {
  const { error } = await client.rpc("alert_worker_tick_persist" as never, {
    p_states: params.states,
    p_events: params.events,
    p_lock_name: params.lockName,
    p_owner: params.owner,
  } as never);
  if (error) throw new Error(`Couldn't persist alert tick: ${error.message}`);
}
