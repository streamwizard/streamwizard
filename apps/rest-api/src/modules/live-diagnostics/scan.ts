export type ScanResult = { ok: true; bytes: number } | { ok: false; reason: "too_large" | "bad_gzip" | "secret" };

/** Text is checked in blocks of about this many characters... */
const SCAN_BLOCK = 1024 * 1024;
/** ...each with this much of the text before it, so a secret cut by a block edge is still seen whole. */
const SCAN_CARRY = 64 * 1024;

/**
 * Unpacks `body` as a stream and asks `isSecret` about the text as it comes, with
 * one block in memory at a time. Stops at the first secret, and as soon as more
 * than `cap` bytes come out.
 */
export async function scanGzip(body: Blob, cap: number, isSecret: (text: string) => boolean): Promise<ScanResult> {
  const reader = body.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let carry = "";
  let pending = "";
  const pendingHoldsSecret = () => {
    const window = carry + pending;
    pending = "";
    carry = window.slice(-SCAN_CARRY);
    return isSecret(window);
  };
  const stop = async (reason: "too_large" | "secret"): Promise<ScanResult> => {
    await reader.cancel().catch(() => {});
    return { ok: false, reason };
  };
  for (;;) {
    let chunk: Uint8Array | undefined;
    try {
      chunk = (await reader.read()).value;
    } catch {
      return { ok: false, reason: "bad_gzip" };
    }
    if (!chunk) break;
    bytes += chunk.byteLength;
    if (bytes > cap) return stop("too_large");
    pending += decoder.decode(chunk, { stream: true });
    if (pending.length >= SCAN_BLOCK && pendingHoldsSecret()) return stop("secret");
  }
  pending += decoder.decode();
  return pendingHoldsSecret() ? { ok: false, reason: "secret" } : { ok: true, bytes };
}
