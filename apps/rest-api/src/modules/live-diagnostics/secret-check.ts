import { holdsSecret } from "@repo/schemas/redact";
import { hashStreamKey } from "@repo/supabase/queries/ingest/ingest";
import type { LiveDiagnosticsSecrets } from "@repo/supabase/queries/live/diagnostics-secrets";

/** A shorter one would turn up in ordinary text. */
const MIN_SECRET_LENGTH = 8;
/** A stream key is 32 random bytes as lowercase hex. */
const STREAM_KEY = /^[0-9a-f]{64}$/;
const STREAM_KEY_LENGTH = 64;
/** One bundle, all its files together. A log has the start of a stream key a few times at most. */
const MAX_KEY_LOOKALIKES = 1000;

/**
 * Says whether a text holds something with the shape of a secret, or one of the
 * user's own. Make one per bundle.
 *
 * Of a stream key we only have its hash and its first characters. So it looks
 * for those characters, takes the 64 that start there, and compares their hash.
 * That also finds a key in the middle of other text.
 */
export function createSecretCheck({ streamKeys, secrets, srtPassphrases }: LiveDiagnosticsSecrets): (text: string) => boolean {
  const plain = [
    ...secrets,
    // Someone's passphrase can be a word that is in every log, such as "streamwizard".
    ...srtPassphrases.filter((passphrase) => !/^[a-z]+$/i.test(passphrase)),
  ].filter((secret) => secret.length >= MIN_SECRET_LENGTH);
  let lookalikes = 0;

  function holdsStreamKey(text: string): boolean {
    for (const { stream_key_prefix: prefix, stream_key_hash: hash } of streamKeys) {
      for (let at = text.indexOf(prefix); at !== -1; at = text.indexOf(prefix, at + 1)) {
        const candidate = text.slice(at, at + STREAM_KEY_LENGTH);
        if (!STREAM_KEY.test(candidate)) continue;
        if (hashStreamKey(candidate) === hash) return true;
        // No log looks like that, so the file is refused instead of checked further.
        if (++lookalikes > MAX_KEY_LOOKALIKES) return true;
      }
    }
    return false;
  }

  return (text) => holdsSecret(text) || plain.some((secret) => text.includes(secret)) || holdsStreamKey(text);
}
