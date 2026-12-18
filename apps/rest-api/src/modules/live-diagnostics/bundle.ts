import { z } from "zod";

// One diagnostics bundle from the phone (SWIRL-497, streamwizard-live
// docs/dev/diagnostics-upload-contract.md): the meta part, the file parts,
// the zip bomb guard and the secret check. No I/O here but reading the parts.

export const MAX_BODY_BYTES = 25 * 1024 * 1024;
export const MAX_FILE_TEXT_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_TEXT_BYTES = 200 * 1024 * 1024;
export const MAX_FILES = 20;

export const FILE_KINDS = [
  "info",
  "event-log",
  "app-log",
  "exit-reasons",
  "crash",
  "settings",
  "phone-state",
  "networks",
  "location",
  "frame-trace",
] as const;

const FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,80}\.(txt|jsonl)\.gz$/;
const epochMs = z.number().int().nonnegative().nullish();

export const metaSchema = z
  .object({
    app_version: z.string().trim().min(1).max(60),
    device: z.string().trim().min(1).max(80),
    android: z.string().trim().min(1).max(40),
    note: z.string().max(500).nullish(),
    includes_location: z.boolean(),
    files: z
      .array(z.object({ name: z.string().regex(FILE_NAME, "Bad file name"), kind: z.enum(FILE_KINDS), from_ms: epochMs, to_ms: epochMs }))
      .min(1)
      .max(MAX_FILES),
  })
  .superRefine((meta, ctx) => {
    if (new Set(meta.files.map((f) => f.name)).size !== meta.files.length) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "File names must be unique" });
    }
    meta.files.forEach((f, i) => {
      if (f.from_ms != null && f.to_ms != null && f.to_ms < f.from_ms) {
        ctx.addIssue({ code: "custom", path: ["files", i, "to_ms"], message: "to_ms is before from_ms" });
      }
    });
    if (!meta.includes_location && meta.files.some((f) => f.kind === "location")) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "A location file needs includes_location" });
    }
  });

export type DiagnosticsMeta = z.infer<typeof metaSchema>;

export interface BundleFile {
  name: string;
  kind: string;
  from_ms: number | null;
  to_ms: number | null;
  /** The gzip body, stored as is. */
  body: Blob;
}

export type ParsedBundle = { ok: true; meta: DiagnosticsMeta; files: BundleFile[] } | { ok: false; error: string };

const bad = (error: string): ParsedBundle => ({ ok: false, error });

/**
 * The meta part and exactly one file part per meta.files entry. A file part
 * must arrive as a file (Content-Disposition with a filename): without one
 * the multipart parser hands back text and the gzip bytes are lost.
 */
export async function parseBundle(form: FormData): Promise<ParsedBundle> {
  const metaParts = form.getAll("meta");
  if (metaParts.length !== 1) return bad("Expected one meta part");
  const metaPart = metaParts[0]!;
  let metaJson: unknown;
  try {
    metaJson = JSON.parse(typeof metaPart === "string" ? metaPart : await metaPart.text());
  } catch {
    return bad("meta is not JSON");
  }
  const parsed = metaSchema.safeParse(metaJson);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return bad(`meta.${issue.path.join(".")}: ${issue.message}`);
  }
  const meta = parsed.data;

  const expected = new Set(["meta", ...meta.files.map((f) => f.name)]);
  for (const key of new Set(form.keys())) {
    if (!expected.has(key)) return bad(`Unexpected part: ${key.slice(0, 100)}`);
  }

  const files: BundleFile[] = [];
  for (const f of meta.files) {
    const parts = form.getAll(f.name);
    if (parts.length === 0) return bad(`Missing part: ${f.name}`);
    if (parts.length > 1) return bad(`Duplicate part: ${f.name}`);
    const body = parts[0]!;
    if (typeof body === "string") return bad(`Part ${f.name} must be sent as a file`);
    files.push({ name: f.name, kind: f.kind, from_ms: f.from_ms ?? null, to_ms: f.to_ms ?? null, body });
  }
  return { ok: true, meta, files };
}

export type ScanResult = { ok: true; bytes: number } | { ok: false; reason: "too_large" | "bad_gzip" | "secret" };

/** Text is checked in blocks of about this many characters... */
const SCAN_BLOCK = 1024 * 1024;
/** ...each with this much of the text before it, so a secret cut by a block edge is still seen whole. */
const SCAN_CARRY = 64 * 1024;

/**
 * Gunzips `body` as a stream and runs holdsSecret over the text as it comes,
 * holding only one block at a time. Gives up as soon as more than `cap`
 * bytes come out (zip bomb guard: the stream hands out 16 KiB at a time).
 */
export async function scanGzip(body: Blob, cap: number, ownSecrets: readonly string[]): Promise<ScanResult> {
  const reader = body.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let carry = "";
  let pending = "";
  const scanPending = () => {
    const window = carry + pending;
    pending = "";
    carry = window.slice(-SCAN_CARRY);
    return holdsSecret(window, ownSecrets);
  };
  const stop = async (reason: "too_large" | "secret"): Promise<ScanResult> => {
    await reader.cancel().catch(() => {});
    return { ok: false, reason };
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > cap) return await stop("too_large");
      pending += decoder.decode(value, { stream: true });
      if (pending.length >= SCAN_BLOCK && scanPending()) return await stop("secret");
    }
    pending += decoder.decode();
  } catch {
    return { ok: false, reason: "bad_gzip" };
  }
  return scanPending() ? { ok: false, reason: "secret" } : { ok: true, bytes };
}

// The same shapes the phone redacts (AppLogFormat.kt): finding one here means
// the redaction missed it. Its placeholder "<redacted>" matches none of them.
const SECRET_PATTERNS = [
  /\bsrt(?:la)?:\/\/[^\s"'<>]+/i,
  // Spaces or tabs only: a line ending in "basic" must not swallow the next line.
  /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/i,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
];

/** Own secrets shorter than this are skipped: they would match ordinary text. */
const MIN_OWN_SECRET_LENGTH = 8;

/** True when `text` holds an srt/srtla URL, an HTTP credential, a JWT or one of `ownSecrets` literally. */
export function holdsSecret(text: string, ownSecrets: readonly string[]): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return ownSecrets.some((secret) => secret.length >= MIN_OWN_SECRET_LENGTH && text.includes(secret));
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** SWD- and 8 Crockford base32 characters from the CSPRNG, as two groups of 4 (40 bits). */
export function newDiagnosticsRef(): string {
  // 256 is a multiple of 32, so `& 31` keeps every character equally likely.
  const chars = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => CROCKFORD[b & 31]).join("");
  return `SWD-${chars.slice(0, 4)}-${chars.slice(4)}`;
}
