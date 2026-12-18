// Secret shapes in free text: the Live diagnostics upload check (SWIRL-497,
// refuses a bundle that holds one) and every log line or error text staff see
// (SWIRL-498, replaced by "<redacted>"). One copy for rest-api and web-admin.

export const REDACTED = "<redacted>";
export const MASKED_IP = "<ip>";

// The same shapes the phone redacts (AppLogFormat.kt): finding one in an
// upload means the redaction missed it. "<redacted>" matches none of them.
export const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsrt(?:la)?:\/\/[^\s"'<>]+/i,
  // Spaces or tabs only: a line ending in "basic" must not swallow the next line.
  /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/i,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
];

/** Own secrets shorter than this are skipped: they would match ordinary text. */
const MIN_OWN_SECRET_LENGTH = 8;

/** True when `text` holds an srt/srtla URL, an HTTP credential, a JWT or one of `ownSecrets` literally. */
export function holdsSecret(text: string, ownSecrets: readonly string[] = []): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return ownSecrets.some((secret) => secret.length >= MIN_OWN_SECRET_LENGTH && text.includes(secret));
}

// Shown text gets more than the upload check refuses: server logs were never
// redacted at the source. Order matters: URLs and credentials first, so their
// parts are gone before the narrower rules run.
const DISPLAY_PATTERNS: readonly RegExp[] = [
  ...SECRET_PATTERNS.map((p) => new RegExp(p.source, `${p.flags}g`)),
  /\brtmps?:\/\/[^\s"'<>]+/gi,
  // streamid=..., passphrase=..., stream_key=..., ?key=..., token=...
  /[A-Za-z_]*(?:streamid|passphrase|password|passwd|secret|token|key)=[^\s&"',;]+/gi,
  // "stream_key": "...", "password":"..."
  /"[A-Za-z_]*(?:passphrase|password|passwd|secret|token|key)"\s*:\s*"[^"]*"/gi,
];

// A long run of key characters (stream keys are 64 hex, session secrets 43
// base64url). UUIDs are ids staff need, so a run that is exactly one stays.
const KEY_LIKE_RUN = /[A-Za-z0-9_-]{32,}/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
// Four or more groups, or a "::" form. Not "12:34:56" (a time) and not a
// Rust path like "srt_in::conn": no word character or colon on either side.
const IPV6 = /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?)(?![\w:])/gi;

/**
 * `text` with every secret shape, key-like run and own secret replaced by
 * "<redacted>" and every IPv4/IPv6 address by "<ip>". For a line or a whole
 * file; the result is safe to show or download.
 */
export function redact(text: string, ownSecrets: readonly string[] = []): string {
  let out = text;
  for (const secret of ownSecrets) {
    if (secret.length >= MIN_OWN_SECRET_LENGTH) out = out.split(secret).join(REDACTED);
  }
  for (const pattern of DISPLAY_PATTERNS) out = out.replace(pattern, REDACTED);
  out = out.replace(KEY_LIKE_RUN, (run) => (UUID.test(run) ? run : REDACTED));
  return out.replace(IPV4, MASKED_IP).replace(IPV6, MASKED_IP);
}
