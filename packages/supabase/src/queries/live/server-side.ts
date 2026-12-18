import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";

// The stored server side of a StreamWizard Live diagnostics bundle
// (SWIRL-498): one user's live sessions, ingest connections, key labels and
// scene switches in a time range. Service role only. Named columns only:
// never secret_*, stream_key, created_ip or remote_ip.

type DBClient = SupabaseClient<Database>;

const ROW_LIMIT = 200;

export interface LiveSessionSummary {
  id: string;
  /** 16 lowercase hex; the ingest logs it as `session=` (for the Loki search only, never shown). */
  wire_id: string;
  key_id: string;
  node_id: string | null;
  created_at: string;
  expires_at: string;
  ended_at: string | null;
  revoked_at: string | null;
  latency_ms: number | null;
}

export interface IngestSessionSummary {
  id: string;
  live_session_id: string | null;
  node_id: string | null;
  protocol: string;
  started_at: string;
  ended_at: string | null;
  last_bitrate_kbps: number | null;
}

export interface LiveServerSideRows {
  liveSessions: LiveSessionSummary[];
  ingestSessions: IngestSessionSummary[];
  /** Key id -> label. */
  keyLabels: Record<string, string>;
}

const endOf = (s: LiveSessionSummary) =>
  Math.min(...[s.ended_at, s.revoked_at, s.expires_at].filter((t): t is string => t !== null).map((t) => Date.parse(t)));

/** Sessions and connections that overlap [fromIso, toIso], oldest first. Throws on a read error. */
export async function getLiveServerSideRows(client: DBClient, userId: string, fromIso: string, toIso: string): Promise<LiveServerSideRows> {
  const [live, ingest, keys] = await Promise.all([
    // A session can end before expires_at (ended or revoked): the exact cut is below.
    client
      .from("live_sessions")
      .select("id, wire_id, key_id, node_id, created_at, expires_at, ended_at, revoked_at, latency_ms")
      .eq("user_id", userId)
      .lte("created_at", toIso)
      .gte("expires_at", fromIso)
      .order("created_at")
      .limit(ROW_LIMIT),
    client
      .from("ingest_sessions")
      .select("id, live_session_id, node_id, protocol, started_at, ended_at, last_bitrate_kbps")
      .eq("user_id", userId)
      .lte("started_at", toIso)
      .or(`ended_at.is.null,ended_at.gte.${fromIso}`)
      .order("started_at")
      .limit(ROW_LIMIT),
    client.from("ingest_stream_keys").select("id, label").eq("user_id", userId),
  ]);
  for (const result of [live, ingest, keys]) if (result.error) throw result.error;

  const from = Date.parse(fromIso);
  return {
    liveSessions: (live.data ?? []).filter((s) => endOf(s) >= from),
    ingestSessions: ingest.data ?? [],
    keyLabels: Object.fromEntries((keys.data ?? []).map((k) => [k.id, k.label])),
  };
}

export interface SceneSwitchEventRow {
  created_at: string;
  event_data: Json;
}

/** The user's obs.scene_switch stream events in the range: the fallback when Influx has no decisions. */
export async function listSceneSwitchEvents(client: DBClient, twitchUserId: string, fromIso: string, toIso: string): Promise<SceneSwitchEventRow[]> {
  const { data, error } = await client
    .from("stream_events")
    .select("created_at, event_data")
    .eq("broadcaster_id", twitchUserId)
    .eq("event_type", "obs.scene_switch")
    .gte("created_at", fromIso)
    .lte("created_at", toIso)
    .order("created_at")
    .limit(ROW_LIMIT);
  if (error) throw error;
  return data ?? [];
}
