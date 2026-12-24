// The time range of a bundle's server side, with 10 minutes on each side: from
// the first line of the logs to the moment of sending, at most the newest 12
// hours of that. The phone makes the other files (settings, networks, ...) when it
// sends, so only the logs and crash reports say when the stream was. Sent more
// than 2 hours after it, the range ends with the stream: 12 hours back from a send
// the next day would miss it. File times come from the phone, so the range also
// stays in the week before the bundle was sent: a wrong phone clock can't point
// the queries at another time.

export const RANGE_PAD_MS = 10 * 60_000;
export const RANGE_CAP_MS = 12 * 60 * 60_000;
export const RANGE_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
/** Sent longer after the stream than this: the range ends with the stream. */
export const SENT_LATE_MS = 2 * 60 * 60_000;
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

type FileTimes = { kind: string; from_ms: number | null; to_ms: number | null };

/** The earliest and latest time of the files of these kinds; null when they have none. */
function span(files: readonly FileTimes[], ...kinds: string[]): [number, number] | null {
  const times = files
    .filter((f) => kinds.length === 0 || kinds.includes(f.kind))
    .flatMap((f) => [f.from_ms, f.to_ms])
    .filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  return times.length ? [Math.min(...times), Math.max(...times)] : null;
}

/** Throws when `createdAt` isn't a usable time. */
export function serverRange(files: readonly FileTimes[], createdAt: string): ServerRange {
  const sent = Date.parse(createdAt);
  if (!Number.isFinite(sent) || Math.abs(sent) > MAX_DATE_MS - 2 * RANGE_LOOKBACK_MS) throw new Error("bundle has no usable send time");
  const floor = sent - RANGE_LOOKBACK_MS;
  const ceiling = sent + RANGE_PAD_MS;

  const all = span(files) ?? [sent, sent];
  // A log or crash report from before that week isn't about this stream.
  const recent = files.filter((f) => (f.to_ms ?? f.from_ms ?? sent) > floor);
  const stream = span(recent, "event-log", "app-log") ?? span(recent, "crash");
  // The app log stops with the stream; the event log also gets a line when a setting changes later.
  const streamEnd = span(recent, "app-log")?.[1] ?? stream?.[1] ?? sent;

  let from = (stream ?? all)[0] - RANGE_PAD_MS;
  let to = (sent - streamEnd > SENT_LATE_MS ? streamEnd : all[1]) + RANGE_PAD_MS;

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
