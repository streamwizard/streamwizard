// Secret shapes in free text: the Live diagnostics upload check (SWIRL-497,
// refuses a bundle that holds one) and every log line or error text staff see
// (SWIRL-498, replaced by "<redacted>"). One copy for rest-api and web-admin.
//
// Every pattern runs in linear time on hostile input: each may start at most
// once per word or run (a lookbehind rejects starts inside one), and no two
// quantifiers can trade the same characters. Keep it that way: a pattern
// like `[a-z]*key=` without an anchor is quadratic on a long run of letters.

export const REDACTED = "<redacted>";
export const MASKED_IP = "<ip>";
export const LINE_CUT = " [line cut]";

// The shapes the phone redacts (AppLogFormat.kt): finding one in an upload
// means the redaction missed it. "<redacted>" matches none of them.
export const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsrt(?:la)?:\/\/[^\s"'<>]+/i,
  // Spaces or tabs only: a line ending in "basic" must not swallow the next line.
  /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/i,
];

// JWTs: `\beyJ<seg>.<seg>.<seg>`. As one regex that is quadratic on
// "eyJa-eyJa-eyJa-..." (every "-eyJ" starts a scan to the end of the run), so
// a dotted run is matched once and searched by hand.
const DOTTED_RUN = /(?<![A-Za-z0-9_-]|[A-Za-z0-9_-]\.)[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/g;

/** Start and end in `run` of every JWT, left to right. Same matches as `\beyJ[s]+\.[s]+\.[s]+` with s = [A-Za-z0-9_-]. */
function jwtSpans(run: string, firstOnly = false): [number, number][] {
  const segs = run.split(".");
  const spans: [number, number][] = [];
  let offset = 0;
  for (let i = 0; i + 2 < segs.length; i++) {
    const seg = segs[i]!;
    let hit = -1;
    for (let p = seg.indexOf("eyJ"); p !== -1 && hit === -1; p = seg.indexOf("eyJ", p + 1)) {
      // A word boundary before "e" ("-" is not a word character), and at least one character after "eyJ".
      if ((p === 0 || seg[p - 1] === "-") && p + 3 < seg.length) hit = p;
    }
    if (hit !== -1) {
      const end = offset + seg.length + 1 + segs[i + 1]!.length + 1 + segs[i + 2]!.length;
      spans.push([offset + hit, end]);
      if (firstOnly) return spans;
      // The match takes the next two segments whole; the search goes on after them.
      offset = end + 1;
      i += 2;
      continue;
    }
    offset += seg.length + 1;
  }
  return spans;
}

// Both skip the run pass when there is no "eyJ" at all: that pass is linear
// but far slower than indexOf, and the upload check reads up to 200 MiB.
function holdsJwt(text: string): boolean {
  if (!text.includes("eyJ")) return false;
  for (const m of text.matchAll(DOTTED_RUN)) if (jwtSpans(m[0], true).length) return true;
  return false;
}

function redactJwts(text: string): string {
  if (!text.includes("eyJ")) return text;
  return text.replace(DOTTED_RUN, (run) => {
    let out = "";
    let at = 0;
    for (const [start, end] of jwtSpans(run)) {
      out += run.slice(at, start) + REDACTED;
      at = end;
    }
    return out + run.slice(at);
  });
}

/** Own secrets shorter than this are skipped: they would match ordinary text. */
const MIN_OWN_SECRET_LENGTH = 8;

/**
 * True when `text` holds an srt/srtla URL, an HTTP Bearer/Basic credential,
 * a JWT or one of `ownSecrets` literally. The upload check: narrower than
 * redact() on purpose, so ordinary phone logs still pass.
 */
export function holdsSecret(text: string, ownSecrets: readonly string[] = []): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text)) || holdsJwt(text)) return true;
  return ownSecrets.some((secret) => secret.length >= MIN_OWN_SECRET_LENGTH && text.includes(secret));
}

// Shown text gets more than the upload check refuses: server logs were never
// redacted at the source. Order matters: whole credentials first, so the
// narrower rules only see what is left.
const VALUE = String.raw`[^\s"'\\,;&]+`;
const QUOTES = String.raw`["'\\]*`;
const DISPLAY_PATTERNS: readonly RegExp[] = [
  ...SECRET_PATTERNS.map((p) => new RegExp(p.source, `${p.flags}g`)),
  /\brtmps?:\/\/[^\s"'<>]+/gi,
  // Header lines: the whole value, whatever the scheme ("Token x", "Digest ..."); the name stays.
  // Bounded lookbehind: an unbounded run of spaces in it would be rescanned at every position.
  /(?<=(?<![A-Za-z0-9_-])(?:authorization|proxy-authorization|x-api-key|cookie|set-cookie)["'\\]{0,2}[ \t]{0,8}[:=][ \t]{0,8})[^\s][^\r\n]*/gi,
  // An SRT stream id runs to whitespace: "#!::r=key,s=secret,m=publish".
  /(?<![A-Za-z0-9_])streamid[ \t]*[:=][ \t]*\S+/gi,
  // "passphrase x", "password: x", "token=x", "\"secret\":\"x\"", "api_key x". The
  // separator is ":" or "=" with optional spaces, or spaces alone: one way to split, so linear.
  new RegExp(String.raw`(?<![A-Za-z0-9])(?:passphrase|passwd|password|secret|token|api[-_]?key)${QUOTES}(?:\s*[:=]\s*|\s+)${QUOTES}${VALUE}`, "gi"),
  // "stream_key=x", "key: x", "{\"output_key\":\"x\"}": a name ending in "key" needs ":" or "=".
  // Lazy prefix from one start per word, so "stream_key_id=<uuid>" stays.
  new RegExp(String.raw`(?<![A-Za-z0-9_])[A-Za-z0-9_]*?key${QUOTES}[ \t]*[:=][ \t]*${QUOTES}${VALUE}`, "gi"),
  // Twitch chat tokens.
  /(?<![A-Za-z0-9_])oauth:[A-Za-z0-9]+/gi,
];

// A long run of key characters (stream keys are 64 hex, session secrets 43
// base64url, Twitch tokens 30). A run that is exactly one UUID stays: staff need ids.
// A run with no letter or no digit stays too (OBS's "-----" separators, long snake_case names).
const KEY_LIKE_RUN = /[A-Za-z0-9_-]{30,}/g;
const LETTER_AND_DIGIT = /^(?=[^A-Za-z]*[A-Za-z])(?=\D*\d)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
// Four to eight groups, or a "::" form (bounded: at most 8 groups in all). Not "12:34:56" (a time) and not a
// Rust path like "srt_in::conn": no word character or colon on either side.
const IPV6 = /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?![\w:])/gi;

/**
 * `text` with every secret shape, key-like run and own secret replaced by
 * "<redacted>" and every IPv4/IPv6 address by "<ip>". Cap long lines first
 * (redactLine): the result is safe to show or download.
 */
export function redact(text: string, ownSecrets: readonly string[] = []): string {
  let out = text;
  for (const secret of ownSecrets) {
    if (secret.length >= MIN_OWN_SECRET_LENGTH) out = out.split(secret).join(REDACTED);
  }
  for (const pattern of DISPLAY_PATTERNS) out = out.replace(pattern, REDACTED);
  out = redactJwts(out);
  out = out.replace(KEY_LIKE_RUN, (run) => (UUID.test(run) || !LETTER_AND_DIGIT.test(run) ? run : REDACTED));
  return out.replace(IPV4, MASKED_IP).replace(IPV6, MASKED_IP);
}

/** How far back a cut looks for whitespace, so it doesn't leave the first part of a key showing. */
const CUT_BACKOFF = 512;

/** `line` cut to at most `max` characters (plus LINE_CUT), at whitespace when there is some near the end. */
export function capLine(line: string, max: number): string {
  if (line.length <= max) return line;
  const floor = Math.max(0, max - CUT_BACKOFF);
  let end = max;
  while (end > floor && !/\s/.test(line[end - 1]!)) end--;
  return line.slice(0, end) + LINE_CUT;
}

/** capLine, then redact: for one log line of untrusted length. */
export function redactLine(line: string, max: number): string {
  return redact(capLine(line, max));
}
