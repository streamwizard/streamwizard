// Text for the inline "View" of a diagnostics file (SWIRL-498): at most
// 2 MiB, and the end of the file when it is longer (logs matter most there).

export const VIEW_MAX_BYTES = 2 * 1024 * 1024;
/** The phone's own cap per file (rest-api MAX_FILE_TEXT_BYTES); a stored file that inflates past it is not shown. */
export const MAX_INFLATED_BYTES = 64 * 1024 * 1024;

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * `tail` (the last bytes of a `total`-byte text) as text: whole when the text
 * fits in `max`, else its last `max` bytes from the first line start, after a
 * marker line. Starting on a line start never shows half of a secret.
 */
export function tailText(tail: Uint8Array, total = tail.byteLength, max = VIEW_MAX_BYTES): string {
  if (total <= max) return decode(tail);
  const last = tail.subarray(Math.max(0, tail.byteLength - max));
  const newline = last.indexOf(10);
  const from = newline === -1 ? last.byteLength : newline + 1;
  return `# showing the last ${max / 1024 / 1024} MiB of ${(total / 1024 / 1024).toFixed(1)} MiB; download for all of it\n${decode(last.subarray(from))}`;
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
