import type { AdminContext } from "@/lib/auth/admin-context";
import { redactLine } from "@repo/schemas/redact";
import { LIVE_DIAGNOSTICS_BUCKET } from "@repo/supabase/queries/live/diagnostics";
import { MAX_OBS_LINE } from "@/lib/live-diagnostics/obs-logs";

// Text for the inline "View" of a diagnostics file (SWIRL-498): at most
// 2 MiB, and the end of the file when it is longer (logs matter most there).

export const VIEW_MAX_BYTES = 2 * 1024 * 1024;
/** The phone's own cap per file (rest-api MAX_FILE_TEXT_BYTES); a stored file that inflates past it is not shown. */
export const MAX_INFLATED_BYTES = 64 * 1024 * 1024;

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * `tail` (the last bytes of a `total`-byte text) as text: whole when the text
 * fits in 2 MiB, else its last 2 MiB from the first line start, after a
 * marker line. Starting on a line start never shows half of a secret.
 * `source` "fetched": `total` is what we fetched, not the whole file (the OBS node cuts at 10 MiB).
 */
export function tailText(tail: Uint8Array, total = tail.byteLength, source: "file" | "fetched" = "file"): string {
  if (total <= VIEW_MAX_BYTES) return decode(tail);
  const start = Math.max(0, tail.byteLength - VIEW_MAX_BYTES);
  // From one byte before the window: a window that starts right after "\n" keeps its first line.
  const newline = start === 0 ? tail.indexOf(10) : tail.indexOf(10, start - 1);
  const from = newline === -1 ? tail.byteLength : newline + 1;
  const size = `${(total / 1024 / 1024).toFixed(1)} MiB`;
  const marker = source === "file" ? `# showing the last 2 MiB of ${size}; download for all of it` : `# showing the last 2 MiB of the ${size} fetched`;
  return `${marker}\n${decode(tail.subarray(from))}`;
}

/**
 * Inflates a gzip body as it streams, keeping only its last `keep` bytes.
 * Null when it inflates past `cap`: it stops there, so a bomb is never inflated whole.
 */
export async function gunzipTail(
  body: Blob,
  keep = VIEW_MAX_BYTES,
  cap = MAX_INFLATED_BYTES,
): Promise<{ tail: Uint8Array; total: number } | null> {
  const reader = body.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let held = 0;
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
    held += value.byteLength;
    while (held - chunks[0]!.byteLength >= keep) held -= chunks.shift()!.byteLength;
  }
  return { tail: Buffer.concat(chunks), total };
}

/**
 * One stored bundle file as text to show: inflated with a cap, at most its
 * last 2 MiB, every line redacted again. Null when it is too large to show.
 * Throws when storage fails. `path` must come from the bundle's own file list.
 */
export async function readBundleText(client: AdminContext["adminClient"], path: string): Promise<string | null> {
  const { data: blob, error } = await client.storage.from(LIVE_DIAGNOSTICS_BUCKET).download(path);
  if (error || !blob) throw error ?? new Error("no file");
  const inflated = await gunzipTail(blob);
  if (!inflated) return null;
  // The phone redacted it and the upload check refused secrets; this is defence in depth.
  return tailText(inflated.tail, inflated.total)
    .split("\n")
    .map((line) => redactLine(line, MAX_OBS_LINE))
    .join("\n");
}
