// The rules for a stream key's SRT passphrase, shared by the form and the
// server action. The SRT library takes 10 to 79 characters. An own passphrase
// is longer than its minimum, because short ones are easier to guess.

export const SRT_PASSPHRASE_MIN = 16;
export const SRT_PASSPHRASE_MAX = 79;
const GENERATED_LENGTH = 32;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Why `value` can't be the passphrase of a key, or null when it can. We keep
 * the first characters of a stream key and not the key, so a passphrase that
 * holds those is taken for the key or the start of it. Any other part of the
 * key is only noticed with `streamKey`, which the page has right after the key
 * was made.
 */
export function srtPassphraseProblem(value: string, keyPrefix: string, streamKey: string | null = null): string | null {
  if (value.length < SRT_PASSPHRASE_MIN || value.length > SRT_PASSPHRASE_MAX) {
    return `Use ${SRT_PASSPHRASE_MIN} to ${SRT_PASSPHRASE_MAX} characters.`;
  }
  if (!/^[\x21-\x7E]+$/.test(value)) return "Use only letters, digits and symbols. No spaces or accents.";
  if ((keyPrefix && value.includes(keyPrefix)) || streamKey?.includes(value)) {
    return "Don't use your stream key, or part of it, as the passphrase.";
  }
  return null;
}

/**
 * The one passphrase field: the problem to show (none while empty), whether it
 * differs from the saved passphrase, and whether Save may send it.
 */
export function passphraseFieldState(
  value: string,
  saved: string | null,
  keyPrefix: string,
  streamKey: string | null = null,
) {
  const problem = value ? srtPassphraseProblem(value, keyPrefix, streamKey) : null;
  const changed = value !== (saved ?? "");
  return { problem, changed, canSave: changed && value !== "" && !problem };
}

/** 32 characters from [A-Za-z0-9], from the platform's crypto random. */
export function generateSrtPassphrase(): string {
  let out = "";
  const bytes = new Uint8Array(64);
  while (out.length < GENERATED_LENGTH) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      // 248 = 4 * 62: without the bytes above it every character is equally likely.
      if (byte < 248 && out.length < GENERATED_LENGTH) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}
