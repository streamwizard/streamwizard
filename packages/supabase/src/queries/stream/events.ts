import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { withMetrics } from "../../lib/with-metrics";

/** The stream_events timeline, plus the live-status reads that stamp each row. */

type DBClient = SupabaseClient<Database>;
type StreamEventInsert = Database["public"]["Tables"]["stream_events"]["Insert"];

export const insertStreamEvent = withMetrics(
  "stream_events",
  "insert",
  async (client: DBClient, event: StreamEventInsert) => client.from("stream_events").insert(event),
);

/**
 * Takes on one EventSub message. `data` holds a row for the first caller and
 * none for every later one, also when two ask at the same moment.
 */
export const claimTwitchEventMessage = withMetrics(
  "twitch_event_messages",
  "upsert",
  async (client: DBClient, messageId: string, signal: AbortSignal) =>
    client
      .from("twitch_event_messages")
      .upsert({ message_id: messageId }, { onConflict: "message_id", ignoreDuplicates: true })
      .select("message_id")
      .abortSignal(signal),
);

/** The broadcaster's current stream and when it started (the origin for event offsets), or null when they aren't live. */
export const selectLiveStream = withMetrics(
  "broadcaster_live_status",
  "select",
  async (client: DBClient, broadcasterId: string) =>
    client
      .from("broadcaster_live_status")
      .select("stream_id, stream_started_at")
      .eq("broadcaster_id", broadcasterId)
      .eq("is_live", true)
      // maybeSingle: "not live" is zero rows, not an error — .single() made
      // every offline lookup count as a failed query in db.query_error_rate.
      .maybeSingle(),
);
