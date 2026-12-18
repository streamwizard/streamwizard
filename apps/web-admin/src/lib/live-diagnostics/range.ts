// The time range of a bundle's server side (SWIRL-498): the files' earliest
// from_ms to latest to_ms (created_at when they have none), padded by 10
// minutes each side, at most the newest 12 hours of that.

export const RANGE_PAD_MS = 10 * 60_000;
export const RANGE_CAP_MS = 12 * 60 * 60_000;

export interface ServerRange {
  fromMs: number;
  toMs: number;
  /** True when the 12 hour cap cut off the older part. */
  capped: boolean;
}

type FileTimes = { from_ms: number | null; to_ms: number | null };

export function serverRange(files: readonly FileTimes[], createdAt: string): ServerRange {
  const sent = Date.parse(createdAt);
  const times = files.flatMap((f) => [f.from_ms, f.to_ms]).filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  const from = (times.length ? Math.min(...times) : sent) - RANGE_PAD_MS;
  const to = (times.length ? Math.max(...times) : sent) + RANGE_PAD_MS;
  const capped = to - from > RANGE_CAP_MS;
  return { fromMs: capped ? to - RANGE_CAP_MS : from, toMs: to, capped };
}
