import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedToken } from "../../crypto";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
type TableName = keyof Database["public"]["Tables"];

/**
 * Every column group encrypted with the token keyring (`@repo/supabase/crypto`):
 * `<prefix>_ciphertext`, `<prefix>_iv` and `<prefix>_tag` on a table keyed by
 * `id`. A new encrypted column goes in this list, so key rotation reaches it.
 */
export const ENCRYPTED_COLUMNS = [
  { table: "integrations_twitch", prefix: "access_token" },
  { table: "integrations_twitch", prefix: "refresh_token" },
  { table: "twitch_app_token", prefix: "access_token" },
  { table: "obs_instances", prefix: "obs_ws_password" },
  { table: "obs_instances", prefix: "vnc_password" },
  { table: "obs_node_api_keys", prefix: "key" },
  { table: "ingest_nodes", prefix: "control_secret" },
  { table: "ingest_output_keys", prefix: "output_key" },
  { table: "ingest_stream_keys", prefix: "srt_passphrase" },
  { table: "live_sessions", prefix: "secret" },
  { table: "plugin_sessions", prefix: "secret" },
] as const satisfies readonly { table: TableName; prefix: string }[];

export type EncryptedColumn = (typeof ENCRYPTED_COLUMNS)[number];

export interface StoredEncryptedValue {
  id: string;
  ciphertext: string;
  iv: string;
  tag: string;
}

// The column names are built from the list above, which the generated types
// can't follow, so these two helpers use the untyped client. Everything they
// return is checked or narrowed before use.
function untyped(client: DBClient): SupabaseClient {
  return client as unknown as SupabaseClient;
}

/** One page of stored values in `column`, ordered by id, after `afterId`. */
export async function listEncryptedValues(
  client: DBClient,
  column: EncryptedColumn,
  afterId: string | null,
  limit: number,
): Promise<StoredEncryptedValue[]> {
  const c = `${column.prefix}_ciphertext`;
  let query = untyped(client)
    .from(column.table)
    .select(`id, ${c}, ${column.prefix}_iv, ${column.prefix}_tag`)
    .not(c, "is", null)
    .order("id", { ascending: true })
    .limit(limit);
  if (afterId) query = query.gt("id", afterId);
  const { data, error } = await query;
  if (error) throw error;
  return ((data ?? []) as unknown as Record<string, string | null>[]).flatMap((row) => {
    const ciphertext = row[c];
    const iv = row[`${column.prefix}_iv`];
    const tag = row[`${column.prefix}_tag`];
    return row.id && ciphertext && iv && tag ? [{ id: row.id, ciphertext, iv, tag }] : [];
  });
}

/**
 * Replaces one stored value, only if it still holds `previousCiphertext`, so a
 * write that landed meanwhile (a Twitch token refresh) is never overwritten.
 * Returns whether the row was changed.
 */
export async function replaceEncryptedValue(
  client: DBClient,
  column: EncryptedColumn,
  id: string,
  previousCiphertext: string,
  next: EncryptedToken,
): Promise<boolean> {
  const c = `${column.prefix}_ciphertext`;
  const { data, error } = await untyped(client)
    .from(column.table)
    .update({ [c]: next.ciphertext, [`${column.prefix}_iv`]: next.iv, [`${column.prefix}_tag`]: next.authTag })
    .eq("id", id)
    .eq(c, previousCiphertext)
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** One page of output keys still stored as plaintext (from before 20261222145000). */
export async function listPlaintextOutputKeys(
  client: DBClient,
  afterId: string | null,
  limit: number,
): Promise<{ id: string; output_key: string }[]> {
  let query = client
    .from("ingest_output_keys")
    .select("id, output_key")
    .not("output_key", "is", null)
    .order("id", { ascending: true })
    .limit(limit);
  if (afterId) query = query.gt("id", afterId);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).flatMap((row) => (row.output_key ? [{ id: row.id, output_key: row.output_key }] : []));
}

/** Moves one plaintext output key into the encrypted columns, only if it is
 *  still the same key. Returns whether the row was changed. */
export async function encryptPlaintextOutputKey(
  client: DBClient,
  id: string,
  plaintext: string,
  encrypted: EncryptedToken,
): Promise<boolean> {
  const { data, error } = await client
    .from("ingest_output_keys")
    .update({
      output_key: null,
      output_key_ciphertext: encrypted.ciphertext,
      output_key_iv: encrypted.iv,
      output_key_tag: encrypted.authTag,
    })
    .eq("id", id)
    .eq("output_key", plaintext)
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}
