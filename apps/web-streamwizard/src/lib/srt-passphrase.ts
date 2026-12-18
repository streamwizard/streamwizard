// SRT passphrase rules (SWIRL-502), shared by the form and the server action.
// libsrt takes 10 to 79 characters and the database checks that range, but an
// own passphrase needs 16+: a captured handshake allows an offline guess
// (PBKDF2-SHA1, 2048 rounds), so short ones are too weak.

/** Minimum for an own passphrase; the database allows 10. */
export const SRT_PASSPHRASE_MIN = 16;
export const SRT_PASSPHRASE_MAX = 79;
const GENERATED_LENGTH = 32;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Why `value` can't be the passphrase of the key `streamKey`, or null when it can. */
export function srtPassphraseProblem(value: string, streamKey: string): string | null {
  if (value.length < SRT_PASSPHRASE_MIN || value.length > SRT_PASSPHRASE_MAX) {
    return `Use ${SRT_PASSPHRASE_MIN} to ${SRT_PASSPHRASE_MAX} characters.`;
  }
  if (!/^[\x21-\x7E]+$/.test(value)) return "Use only letters, digits and symbols. No spaces or accents.";
  if (streamKey && (value.includes(streamKey) || streamKey.includes(value))) {
    return "Don't use your stream key, or part of it, as the passphrase.";
  }
  return null;
}

/**
 * The one passphrase field: the problem to show (none while empty), whether it
 * differs from the saved passphrase, and whether Save may send it.
 */
export function passphraseFieldState(value: string, saved: string | null, streamKey: string) {
  const problem = value ? srtPassphraseProblem(value, streamKey) : null;
  const changed = value !== (saved ?? "");
  return { problem, changed, canSave: changed && value !== "" && !problem };
}

/** 32 characters from [A-Za-z0-9], from the platform's crypto random. */
export function generateSrtPassphrase(): string {
  let out = "";
  const bytes = new Uint8Array(64);
  while (out.length < GENERATED_LENGTH) {
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      // 248 = 4 * 62: drop the bytes above it so every character is equally likely.
      if (b < 248 && out.length < GENERATED_LENGTH) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return out;
}
