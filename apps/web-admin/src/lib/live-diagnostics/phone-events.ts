// The phone's side of a bundle for the bundle page (SWIRL-506): the important
// lines of its event log, placed in time, and its crashes.
//
// Event log lines are `HH:mm:ss.SSS text` in the phone's local time, with no
// date or zone. The app set the file's to_ms to the epoch time of the last
// line and counts back by the gaps between lines (a step back in the clock is
// a midnight; EventLogFormat.timeRange in the app). We place each line the
// same way, so the times are as good as the phone's clock: approximate.

const DAY_MS = 86_400_000;
const LINE = /^(\d{2}):(\d{2}):(\d{2})\.(\d{3}) (.*)$/;
/** Every 10 s or per bitrate window: noise on a timeline. */
const NOISE = /^(heat|bitrate):/;
const KEEP = /^(stream|sender|recovery|(primary )?link|switch|scene switch|obs|message|cell)/i;
const PROBLEM = /\b(error|errors|fail|failed|failure)\b/i;

export interface PhoneEvent {
  timeMs: number;
  text: string;
  problem: boolean;
}

/** A heat line of the event log (`HH:mm:ss.SSS heat: ...`), for the viewer's "Hide heat lines". */
export const isHeatLine = (line: string) => /^\d{2}:\d{2}:\d{2}\.\d{3} heat:/.test(line);

/** The kept lines of an event log, oldest first; none when the file has no end time. */
export function parsePhoneEventLog(text: string, toMs: number | null): PhoneEvent[] {
  if (toMs === null || !Number.isFinite(toMs)) return [];
  const lines: { tod: number; text: string }[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (m) lines.push({ tod: ((+m[1]! * 60 + +m[2]!) * 60 + +m[3]!) * 1000 + +m[4]!, text: m[5]! });
  }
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

/** App crashes: exit reasons that are a crash or ANR, at least 1 when the bundle has a crash report. */
export function countAppCrashes(exitReasons: string | null, hasCrashFile: boolean): number {
  const fromExits = (exitReasons ?? "").split("\n").filter((l) => !l.startsWith("#") && /\b(crash|ANR)\b/i.test(l)).length;
  return Math.max(fromExits, hasCrashFile ? 1 : 0);
}
