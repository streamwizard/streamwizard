import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken } from "../../crypto";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";
import { readOutputKeySecret } from "../ingest/ingest";
import { readSrtPassphrase, SRT_PASSPHRASE_COLUMNS } from "../ingest/srt-passphrase";

// What a diagnostics file of a user must not hold, for the check of an upload
// in rest-api (service-role client).

type DBClient = SupabaseClient<Database>;

export interface LiveDiagnosticsSecrets {
  /** The user's stream keys, active or not. Only a hash of a key is stored. */
  streamKeys: { stream_key_hash: string; stream_key_prefix: string }[];
  /** As they are: output keys, the secrets of sessions that didn't expire yet and Cloud OBS passwords. */
  secrets: string[];
  /** Also as they are. The user made these up, so one can be an ordinary word. */
  srtPassphrases: string[];
}

/** One of the reads or decryptions failed. Names the table and nothing else. */
export class LiveDiagnosticsSecretsError extends Error {
  constructor(readonly table: string) {
    super(`Couldn't read the secrets in ${table}`);
    this.name = "LiveDiagnosticsSecretsError";
  }
}

const selectStreamKeys = withMetrics("ingest_stream_keys", "select", async (client: DBClient, userId: string) =>
  client.from("ingest_stream_keys").select(`stream_key_hash, stream_key_prefix, ${SRT_PASSPHRASE_COLUMNS}`).eq("user_id", userId),
);
const selectOutputKeys = withMetrics("ingest_output_keys", "select", async (client: DBClient, userId: string) =>
  client.from("ingest_output_keys").select("output_key, output_key_ciphertext, output_key_iv, output_key_tag").eq("user_id", userId),
);
const selectLiveSessions = withMetrics("live_sessions", "select", async (client: DBClient, userId: string, now: string) =>
  client.from("live_sessions").select("secret_ciphertext, secret_iv, secret_tag").eq("user_id", userId).gt("expires_at", now),
);
const selectPluginSessions = withMetrics("plugin_sessions", "select", async (client: DBClient, userId: string, now: string) =>
  client.from("plugin_sessions").select("secret_ciphertext, secret_iv, secret_tag").eq("user_id", userId).gt("expires_at", now),
);
const selectObsPasswords = withMetrics("obs_instances", "select", async (client: DBClient, userId: string) =>
  client
    .from("obs_instances")
    .select(
      "obs_ws_password_ciphertext, obs_ws_password_iv, obs_ws_password_tag, vnc_password_ciphertext, vnc_password_iv, vnc_password_tag",
    )
    .eq("user_id", userId),
);

const decrypt = (ciphertext: string | null, iv: string | null, tag: string | null): string[] =>
  ciphertext && iv && tag ? [decryptToken(ciphertext, iv, tag)] : [];

/** Throws a LiveDiagnosticsSecretsError when any of them can't be read or decrypted: a bundle is never stored unchecked. */
export async function getLiveDiagnosticsSecrets(client: DBClient, userId: string, now: Date): Promise<LiveDiagnosticsSecrets> {
  async function from<Row, Out>(
    table: string,
    read: Promise<{ data: Row[] | null; error: unknown }>,
    values: (row: Row) => Out[],
  ): Promise<Out[]> {
    try {
      const { data, error } = await read;
      if (error) throw error;
      return (data ?? []).flatMap(values);
    } catch {
      // Not even as the cause: an error of a decryption must not travel on.
      throw new LiveDiagnosticsSecretsError(table);
    }
  }
  const at = now.toISOString();

  const [keys, ...secrets] = await Promise.all([
    from("ingest_stream_keys", selectStreamKeys(client, userId), (row) => [
      {
        streamKey: { stream_key_hash: row.stream_key_hash, stream_key_prefix: row.stream_key_prefix },
        srtPassphrase: readSrtPassphrase(row),
      },
    ]),
    from("ingest_output_keys", selectOutputKeys(client, userId), (row) => [readOutputKeySecret(row)]),
    from("live_sessions", selectLiveSessions(client, userId, at), (row) => decrypt(row.secret_ciphertext, row.secret_iv, row.secret_tag)),
    from("plugin_sessions", selectPluginSessions(client, userId, at), (row) => decrypt(row.secret_ciphertext, row.secret_iv, row.secret_tag)),
    from("obs_instances", selectObsPasswords(client, userId), (row) => [
      ...decrypt(row.obs_ws_password_ciphertext, row.obs_ws_password_iv, row.obs_ws_password_tag),
      ...decrypt(row.vnc_password_ciphertext, row.vnc_password_iv, row.vnc_password_tag),
    ]),
  ]);
  return {
    streamKeys: keys.map((key) => key.streamKey),
    srtPassphrases: keys.flatMap((key) => key.srtPassphrase ?? []),
    secrets: secrets.flat(),
  };
}
