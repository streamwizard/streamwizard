// The time range of a bundle's server side (SWIRL-498): the files' earliest
// from_ms to latest to_ms (created_at when they have none), padded by 10
// minutes each side, at most the newest 12 hours of that. File times come
// from the phone, so the range is also kept to the week before the bundle
// was sent: a wrong phone clock can't point the queries at another time.

export const RANGE_PAD_MS = 10 * 60_000;
export const RANGE_CAP_MS = 12 * 60 * 60_000;
export const RANGE_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
/** Date's own limit; past it toISOString() throws. */
const MAX_DATE_MS = 8.64e15;

export interface ServerRange {
  fromMs: number;
  toMs: number;
  /** True when the 12 hour cap cut off the older part. */
  capped: boolean;
  /** True when file times outside [sent - 7 days, sent + 10 min] were pulled in or ignored. */
  clamped: boolean;
}

type FileTimes = { from_ms: number | null; to_ms: number | null };

/** Throws when `createdAt` isn't a usable time. */
export function serverRange(files: readonly FileTimes[], createdAt: string): ServerRange {
  const sent = Date.parse(createdAt);
  if (!Number.isFinite(sent) || Math.abs(sent) > MAX_DATE_MS - 2 * RANGE_LOOKBACK_MS) throw new Error("bundle has no usable send time");
  const floor = sent - RANGE_LOOKBACK_MS;
  const ceiling = sent + RANGE_PAD_MS;

  const times = files.flatMap((f) => [f.from_ms, f.to_ms]).filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  let from = (times.length ? Math.min(...times) : sent) - RANGE_PAD_MS;
  let to = (times.length ? Math.max(...times) : sent) + RANGE_PAD_MS;

  const clampedFrom = Math.max(from, floor);
  const clampedTo = Math.min(to, ceiling);
  let clamped = clampedFrom !== from || clampedTo !== to;
  [from, to] = [clampedFrom, clampedTo];
  // Every file time outside the window: fall back to the send time.
  if (from >= to) {
    [from, to] = [sent - RANGE_PAD_MS, ceiling];
    clamped = true;
  }

  const capped = to - from > RANGE_CAP_MS;
  return { fromMs: capped ? to - RANGE_CAP_MS : from, toMs: to, capped, clamped };
}
