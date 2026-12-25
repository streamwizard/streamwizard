// The phone's side of a bundle for the bundle page: the important lines of its
// event log, placed in time, and its crashes.
//
// Event log lines are `HH:mm:ss.SSS text` in the phone's local time, with no
// date or zone. The app set the file's to_ms to the epoch time of the last
// line and counts back by the gaps between lines (a step back in the clock is
// a midnight; EventLogFormat.timeRange in the app). We place each line the
// same way, so the times are as good as the phone's clock: approximate. When
// the clock falls back an hour (end of summer time), that step back reads as
// a midnight too, so the lines before it land about 23 h early; the app's own
// from_ms has the same error.

const DAY_MS = 86_400_000;
const LINE = /^(\d{2}):(\d{2}):(\d{2})\.(\d{3}) (.*)$/;
/** Every 10 s or per bitrate window: noise on a timeline. */
const NOISE = /^(heat|bitrate):/;
const KEEP = /^(stream|sender|recovery|(primary )?link|switch|scene switch|obs|message|cell)/i;
/** "error", "failed", ...; not "0 errors" or "no errors". */
const PROBLEM = /(?<!\b(?:0|no) )\b(error|errors|fail|failed|failure)\b/i;
/** Phone events on the timeline: the newest this many. */
export const MAX_PHONE_EVENTS = 2000;

export interface PhoneEvent {
  timeMs: number;
  text: string;
  problem: boolean;
}

/** A heat line of the event log (`HH:mm:ss.SSS heat: ...`), for the viewer's "Hide heat lines". */
export const isHeatLine = (line: string) => /^\d{2}:\d{2}:\d{2}\.\d{3} heat:/.test(line);

/** The kept lines of an event log, oldest first; none when the file has no end time. */
function timedLines(text: string): { tod: number; text: string }[] {
  const lines: { tod: number; text: string }[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (m) lines.push({ tod: ((+m[1]! * 60 + +m[2]!) * 60 + +m[3]!) * 1000 + +m[4]!, text: m[5]! });
  }
  return lines;
}

export function parsePhoneEventLog(text: string, toMs: number | null): PhoneEvent[] {
  if (toMs === null || !Number.isFinite(toMs)) return [];
  const lines = timedLines(text);
  const out: PhoneEvent[] = [];
  let t = toMs;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (i < lines.length - 1) t -= (((lines[i + 1]!.tod - lines[i]!.tod) % DAY_MS) + DAY_MS) % DAY_MS;
    const { text: body } = lines[i]!;
    if (NOISE.test(body)) continue;
    const problem = PROBLEM.test(body);
    if (problem || KEEP.test(body)) out.push({ timeMs: t, text: body, problem });
  }
  return out.reverse();
}

const HOUR_MS = 3_600_000;

/**
 * The phone's UTC offset: its last event-log line's time of day against the
 * file's end time (epoch), to the nearest 15 minutes. Null without lines. A time
 * of day can't tell UTC-10 (Hawaii) from UTC+14 (a few islands) or UTC-11 (a few
 * islands) from UTC+13 (New Zealand in summer): it reads as the bigger place.
 */
export function phoneUtcOffsetMs(eventLog: string, toMs: number | null): number | null {
  const last = timedLines(eventLog).at(-1);
  if (!last || toMs === null || !Number.isFinite(toMs)) return null;
  const ahead = Math.round(((((last.tod - toMs) % DAY_MS) + DAY_MS) % DAY_MS) / 900_000) * 900_000;
  return ahead >= 14 * HOUR_MS ? ahead - DAY_MS : ahead;
}

const EXIT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) (.+?), importance /;
const CRASH_REASONS = new Set(["crash", "native crash", "not responding (ANR)"]);
/** Without the phone's offset, an exit time could be in any zone. */
const ANY_ZONE_MS = 14 * HOUR_MS;

/**
 * App crashes in `window` (epoch ms): exit reasons (`yyyy-MM-dd HH:mm:ss
 * <reason>, importance N, status N[, description]` in phone time, the last
 * 10 exits of any age) whose reason is a crash or ANR, and at least 1 when the
 * crash reports file (epoch times) overlaps the window.
 */
export function countAppCrashes(
  exitReasons: string | null,
  crashFile: { from_ms: number | null; to_ms: number | null } | null,
  window: { fromMs: number; toMs: number },
  offsetMs: number | null,
): number {
  const slack = offsetMs === null ? ANY_ZONE_MS : 0;
  const inWindow = (ms: number) => ms >= window.fromMs - slack && ms <= window.toMs + slack;
  const fromExits = (exitReasons ?? "").split("\n").filter((line) => {
    const m = EXIT.exec(line);
    if (!m || !CRASH_REASONS.has(m[7]!)) return false;
    return inWindow(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) - (offsetMs ?? 0));
  }).length;
  const crashTo = crashFile?.to_ms ?? null;
  const crashInWindow = crashTo !== null && crashTo >= window.fromMs && (crashFile!.from_ms ?? crashTo) <= window.toMs;
  return Math.max(fromExits, crashInWindow ? 1 : 0);
}
