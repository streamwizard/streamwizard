import type { SupabaseClient } from "@supabase/supabase-js";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";
import { readOutputKeySecret } from "./ingest";

type DBClient = SupabaseClient<Database>;
type StreamKeyRow = Database["public"]["Tables"]["ingest_stream_keys"]["Row"];

// The keys an account's StreamWizard Live app and OBS plugin may use, for
// rest-api (service-role client). Managing keys is in ./ingest.

/** An active key as the Live phone app picks it. `stream_key_hash` is for
 *  `createLiveSession`'s check and stays server-side. */
export type ActiveIngestKey = Pick<StreamKeyRow, "id" | "label" | "stream_key_hash" | "stream_key_prefix">;

const selectActiveIngestKeys = withMetrics(
  "ingest_stream_keys",
  "select",
  async (client: DBClient, userId: string, keyId?: string) => {
    const query = client
      .from("ingest_stream_keys")
      .select("id, label, stream_key_hash, stream_key_prefix")
      .eq("user_id", userId)
      .eq("is_active", true);
    return (keyId === undefined ? query : query.eq("id", keyId)).order("created_at").order("id");
  },
);

/**
 * The user's active ingest keys, oldest first; with `keyId` only that key
 * (none when it isn't the user's or is off). Throws on error.
 */
export async function listActiveIngestKeysForUser(
  client: DBClient,
  userId: string,
  keyId?: string,
): Promise<ActiveIngestKey[]> {
  const { data, error } = await selectActiveIngestKeys(client, userId, keyId);
  if (error) throw error;
  return data ?? [];
}

/** An account's output key for the OBS plugin, decrypted. `id` and `label` name
 *  the feed to the plugin; a feed is named after its ingest key. */
export interface AccountOutputKey {
  id: string;
  label: string;
  output_key: string;
}

const selectActiveOutputKeySecretsOfUser = withMetrics(
  "ingest_output_keys",
  "select",
  async (client: DBClient, userId: string) =>
    client
      .from("ingest_output_keys")
      .select("id, output_key, output_key_ciphertext, output_key_iv, output_key_tag, ingest_stream_keys!inner(label)")
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
);

/**
 * Every active OBS output key of an account, decrypted, whichever ingest key it
 * hangs under, oldest first (a stable order, so a caller can compare two
 * reads). What a plugin session may receive: the plugin is the account's OBS,
 * not one stream key's. Throws on error and for a key that won't decrypt.
 */
export async function getActiveOutputKeysForUser(client: DBClient, userId: string): Promise<AccountOutputKey[]> {
  const { data, error } = await selectActiveOutputKeySecretsOfUser(client, userId);
  if (error) throw error;
  return (data ?? []).map((row) => ({
    id: row.id,
    label: row.ingest_stream_keys.label,
    output_key: readOutputKeySecret(row),
  }));
}
