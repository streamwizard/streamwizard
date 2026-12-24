import { z } from "zod";
import { DIAGNOSTICS_FILE_NAME } from "@repo/schemas/live-diagnostics";
import type { LiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics";

// One diagnostics bundle as the phone sends it: a meta part and one gzip part
// per file (docs/live/dev/diagnostics-upload-contract.md). An error text here
// goes back to the phone and never repeats what a part held.

const MAX_FILES = 20;
/** Twenty files and a note are a few KB. */
const MAX_META_BYTES = 64 * 1024;

const FILE_KINDS = [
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

const epochMs = z.number().int().nonnegative().nullish();

const metaSchema = z
  .object({
    app_version: z.string().trim().min(1).max(60),
    device: z.string().trim().min(1).max(80),
    android: z.string().trim().min(1).max(40),
    note: z.string().max(500).nullish(),
    includes_location: z.boolean(),
    files: z
      .array(z.object({ name: z.string().regex(DIAGNOSTICS_FILE_NAME, "Bad file name"), kind: z.enum(FILE_KINDS), from_ms: epochMs, to_ms: epochMs }))
      .min(1)
      .max(MAX_FILES),
  })
  .superRefine((meta, ctx) => {
    if (new Set(meta.files.map((file) => file.name)).size !== meta.files.length) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "File names must be unique" });
    }
    if (!meta.includes_location && meta.files.some((file) => file.kind === "location")) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "A location file needs includes_location" });
    }
  });

export type DiagnosticsMeta = Omit<z.infer<typeof metaSchema>, "files">;

/** `body` is the gzip, stored as it came. */
export type BundleFile = LiveDiagnosticsFile & { body: Blob };

export type ParsedBundle = { ok: true; meta: DiagnosticsMeta; files: BundleFile[] } | { ok: false; error: string };

const bad = (error: string): ParsedBundle => ({ ok: false, error });

/**
 * The phone reads an app log's start from the local time in its name, in the
 * zone it is in when it sends. After a flight west or the end of summer time
 * that start can be later than the end, so then it is left out.
 */
const fileTimes = (from_ms: number | null, to_ms: number | null) =>
  from_ms !== null && to_ms !== null && to_ms < from_ms ? { from_ms: null, to_ms } : { from_ms, to_ms };

/**
 * The meta part and exactly one file part per entry in it. A file part must
 * arrive as a file (Content-Disposition with a filename): without one the
 * multipart parser hands back text, and the gzip bytes are lost.
 */
export async function parseBundle(form: FormData): Promise<ParsedBundle> {
  const [metaPart, ...moreMeta] = form.getAll("meta");
  if (metaPart === undefined || moreMeta.length > 0) return bad("Expected one meta part");
  if ((typeof metaPart === "string" ? metaPart.length : metaPart.size) > MAX_META_BYTES) return bad("meta is too large");
  let json: unknown;
  try {
    json = JSON.parse(typeof metaPart === "string" ? metaPart : await metaPart.text());
  } catch {
    return bad("meta is not JSON");
  }
  const parsed = metaSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return bad(`meta.${issue.path.join(".")}: ${issue.message}`);
  }
  const { files: listed, ...meta } = parsed.data;

  const expected = new Set(["meta", ...listed.map((file) => file.name)]);
  if ([...form.keys()].some((name) => !expected.has(name))) return bad("A part that meta doesn't list");

  const files: BundleFile[] = [];
  for (const { name, kind, from_ms, to_ms } of listed) {
    const [body, ...more] = form.getAll(name);
    if (body === undefined) return bad(`Missing part: ${name}`);
    if (more.length > 0) return bad(`Duplicate part: ${name}`);
    if (typeof body === "string") return bad(`Part ${name} must be sent as a file`);
    files.push({ name, kind, size_bytes: body.size, ...fileTimes(from_ms ?? null, to_ms ?? null), body });
  }
  return { ok: true, meta, files };
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** SWD- and 8 random Crockford base32 characters (40 bits), as two groups of 4. */
export function newDiagnosticsRef(): string {
  // 256 is a multiple of 32, so `& 31` keeps every character equally likely.
  const chars = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => CROCKFORD[byte & 31]).join("");
  return `SWD-${chars.slice(0, 4)}-${chars.slice(4)}`;
}
