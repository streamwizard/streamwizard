import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken, encryptToken } from "../../crypto";
import { codeOnlyError } from "../../lib/code-only-error";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

// A stream key's optional SRT passphrase. The ingest hands it to the SRT
// library, so it is stored encrypted, like output keys, and not as a hash.
// Server-side only: its owner's dashboard shows it, the ingest node uses it.

type DBClient = SupabaseClient<Database>;

/** The columns of `ingest_stream_keys` that hold the passphrase: all three or none. */
export const SRT_PASSPHRASE_COLUMNS = "srt_passphrase_ciphertext, srt_passphrase_iv, srt_passphrase_tag" as const;

type StoredSrtPassphrase = Pick<
  Database["public"]["Tables"]["ingest_stream_keys"]["Row"],
  "srt_passphrase_ciphertext" | "srt_passphrase_iv" | "srt_passphrase_tag"
>;

/** What a key without a passphrase stores, and what a read adds on a database without the columns. */
export const NO_SRT_PASSPHRASE: StoredSrtPassphrase = {
  srt_passphrase_ciphertext: null,
  srt_passphrase_iv: null,
  srt_passphrase_tag: null,
};

/** What `ingest_stream_keys` stores for a passphrase. */
function storedSrtPassphrase(passphrase: string): StoredSrtPassphrase {
  const { ciphertext, iv, authTag } = encryptToken(passphrase);
  return { srt_passphrase_ciphertext: ciphertext, srt_passphrase_iv: iv, srt_passphrase_tag: authTag };
}

/** The passphrase of a stored key, or null when it has none. Throws when it
 *  can't be decrypted: a key with a passphrase never looks like one without. */
export function readSrtPassphrase(row: StoredSrtPassphrase): string | null {
  if (!row.srt_passphrase_ciphertext || !row.srt_passphrase_iv || !row.srt_passphrase_tag) return null;
  return decryptToken(row.srt_passphrase_ciphertext, row.srt_passphrase_iv, row.srt_passphrase_tag);
}

/** libsrt takes 10 to 79 characters. No spaces or accents: every encoder app
 *  sends those the same way. The dashboard asks for more than 10. */
const ALLOWED = /^[\x21-\x7e]{10,79}$/;

const updateSrtPassphrase = withMetrics(
  "ingest_stream_keys",
  "update",
  async (client: DBClient, id: string, userId: string, stored: StoredSrtPassphrase) =>
    client.from("ingest_stream_keys").update(stored).eq("id", id).eq("user_id", userId).select("id"),
);

/**
 * Sets (encrypted) or clears (null) the passphrase of one of the user's keys.
 * False when the user has no key with this id. Throws on error, and for a
 * passphrase the SRT library would refuse.
 */
export async function setIngestKeySrtPassphrase(
  client: DBClient,
  id: string,
  userId: string,
  passphrase: string | null,
): Promise<boolean> {
  if (passphrase !== null && !ALLOWED.test(passphrase)) {
    throw new Error("An SRT passphrase is 10 to 79 letters, digits and symbols");
  }
  const stored = passphrase === null ? NO_SRT_PASSPHRASE : storedSrtPassphrase(passphrase);
  const { data, error } = await updateSrtPassphrase(client, id, userId, stored);
  if (error) throw codeOnlyError(error);
  return (data ?? []).length > 0;
}

const selectSrtPassphrases = withMetrics("ingest_stream_keys", "select", async (client: DBClient, userId: string) =>
  client
    .from("ingest_stream_keys")
    .select(`id, ${SRT_PASSPHRASE_COLUMNS}`)
    .eq("user_id", userId)
    .not("srt_passphrase_ciphertext", "is", null),
);

/** The passphrases of the user's keys, decrypted, by key id. A key without one
 *  is left out. Throws on error. */
export async function getSrtPassphrasesForUser(client: DBClient, userId: string): Promise<Map<string, string>> {
  const { data, error } = await selectSrtPassphrases(client, userId);
  // undefined_column: a database without passphrases yet.
  if (error?.code === "42703") return new Map();
  if (error) throw error;
  return new Map(
    (data ?? []).flatMap((row) => {
      const passphrase = readSrtPassphrase(row);
      return passphrase === null ? [] : [[row.id, passphrase] as const];
    }),
  );
}
