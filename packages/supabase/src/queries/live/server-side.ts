import type { SupabaseClient } from "@supabase/supabase-js";
import { POSTGREST_MAX_ROWS } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

// What our side stored about one user's StreamWizard Live streams in a time
// range, for the staff page of a diagnostics bundle (service-role client). The
// columns are named one by one: no session secret, no part of a stream key and
// no address.

type DBClient = SupabaseClient<Database>;
type Tables = Database["public"]["Tables"];

/** `wire_id` is how the ingest names the session in its logs. */
export type LiveSessionSummary = Pick<
  Tables["live_sessions"]["Row"],
  "id" | "wire_id" | "key_id" | "node_id" | "created_at" | "expires_at" | "ended_at" | "revoked_at" | "latency_ms"
>;

export type IngestSessionSummary = Pick<
  Tables["ingest_sessions"]["Row"],
  "id" | "live_session_id" | "node_id" | "protocol" | "started_at" | "ended_at" | "last_bitrate_kbps"
>;

export interface LiveServerSideRows {
  liveSessions: LiveSessionSummary[];
  ingestSessions: IngestSessionSummary[];
  /** By key id. */
  keyLabels: Record<string, string>;
}

const selectLiveSessions = withMetrics("live_sessions", "select", async (client: DBClient, userId: string, from: string, to: string) =>
  client
    .from("live_sessions")
    .select("id, wire_id, key_id, node_id, created_at, expires_at, ended_at, revoked_at, latency_ms")
    .eq("user_id", userId)
    .lte("created_at", to)
    .gte("expires_at", from)
    .order("created_at")
    .limit(POSTGREST_MAX_ROWS),
);

const selectIngestSessions = withMetrics("ingest_sessions", "select", async (client: DBClient, userId: string, from: string, to: string) =>
  client
    .from("ingest_sessions")
    .select("id, live_session_id, node_id, protocol, started_at, ended_at, last_bitrate_kbps")
    .eq("user_id", userId)
    .lte("started_at", to)
    .or(`ended_at.is.null,ended_at.gte.${from}`)
    .order("started_at")
    .limit(POSTGREST_MAX_ROWS),
);

const selectKeyLabels = withMetrics("ingest_stream_keys", "select", async (client: DBClient, userId: string) =>
  client.from("ingest_stream_keys").select("id, label").eq("user_id", userId),
);

/** A session is over once it is ended, revoked or expired, whichever came first. */
const endOf = (session: LiveSessionSummary) =>
  Math.min(...[session.ended_at, session.revoked_at, session.expires_at].flatMap((time) => (time === null ? [] : Date.parse(time))));

/** The user's live sessions and ingest connections that overlap the range, oldest first. Throws on error. */
export async function getLiveServerSideRows(client: DBClient, userId: string, from: Date, to: Date): Promise<LiveServerSideRows> {
  const [live, ingest, keys] = await Promise.all([
    selectLiveSessions(client, userId, from.toISOString(), to.toISOString()),
    selectIngestSessions(client, userId, from.toISOString(), to.toISOString()),
    selectKeyLabels(client, userId),
  ]);
  if (live.error) throw live.error;
  if (ingest.error) throw ingest.error;
  if (keys.error) throw keys.error;
  return {
    liveSessions: (live.data ?? []).filter((session) => endOf(session) >= from.getTime()),
    ingestSessions: ingest.data ?? [],
    keyLabels: Object.fromEntries((keys.data ?? []).map((key) => [key.id, key.label])),
  };
}

export type SceneSwitchEvent = Pick<Tables["stream_events"]["Row"], "created_at" | "event_data">;

const selectSceneSwitches = withMetrics(
  "stream_events",
  "select",
  async (client: DBClient, broadcasterId: string, from: string, to: string) =>
    client
      .from("stream_events")
      .select("created_at, event_data")
      .eq("broadcaster_id", broadcasterId)
      .eq("event_type", "obs.scene_switch")
      .gte("created_at", from)
      .lte("created_at", to)
      .order("created_at")
      .limit(POSTGREST_MAX_ROWS),
);

/** The scene switches in the channel's event log in the range, oldest first. Throws on error. */
export async function listSceneSwitchEvents(client: DBClient, broadcasterId: string, from: Date, to: Date): Promise<SceneSwitchEvent[]> {
  const { data, error } = await selectSceneSwitches(client, broadcasterId, from.toISOString(), to.toISOString());
  if (error) throw error;
  return data ?? [];
}
