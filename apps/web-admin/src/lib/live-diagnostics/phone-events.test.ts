import { describe, expect, test } from "bun:test";
import { countAppCrashes, isHeatLine, parsePhoneEventLog, phoneUtcOffsetMs } from "./phone-events";

const END = Date.UTC(2026, 11, 18, 2, 3, 30, 500);

describe("parsePhoneEventLog", () => {
  const log = [
    "# showing the last 2 MiB of 3.0 MiB; download for all of it",
    "03:03:00.000 stream: live",
    "03:03:10.000 heat: status 2, forecast 0.84 (10 s), battery 41.5 °C",
    "03:03:15.000 bitrate: 4000 kbit/s (min 3000, max 5000 over 10 s)",
    "03:03:20.000 sender error: socket closed",
    "03:03:25.000 audio: muted",
    "03:03:28.000 link 2 down",
    "03:03:30.500 switched to a new session (2 this stream)",
  ].join("\n");

  test("keeps stream, sender, link and switch lines; drops heat, bitrate and others", () => {
    expect(parsePhoneEventLog(log, END).map((e) => e.text)).toEqual([
      "stream: live",
      "sender error: socket closed",
      "link 2 down",
      "switched to a new session (2 this stream)",
    ]);
  });

  test("places lines back from the file's end time by the gaps between them", () => {
    const times = parsePhoneEventLog(log, END).map((e) => e.timeMs);
    expect(times).toEqual([END - 30_500, END - 10_500, END - 2_500, END]);
  });

  test("a step back in the clock is a midnight", () => {
    const events = parsePhoneEventLog("23:59:59.000 stream: live\n00:00:01.000 stream: ended", END);
    expect(events.map((e) => e.timeMs)).toEqual([END - 2_000, END]);
  });

  test("video and audio lines stay when they are a problem; '0 errors' and 'no errors' are not one", () => {
    const events = parsePhoneEventLog(
      ["03:03:00.000 video: encoder error", "03:03:01.000 audio: muted", "03:03:02.000 link 1 up, 0 errors", "03:03:03.000 stream: no errors"].join("\n"),
      END,
    );
    expect(events.map((e) => [e.text, e.problem])).toEqual([
      ["video: encoder error", true],
      ["link 1 up, 0 errors", false],
      ["stream: no errors", false],
    ]);
  });

  test("errors and failures are problems", () => {
    const events = parsePhoneEventLog(log + "\n03:03:31.000 new session request failed: timeout", END + 500);
    expect(events.filter((e) => e.problem).map((e) => e.text)).toEqual(["sender error: socket closed", "new session request failed: timeout"]);
  });

  test("no end time: nothing can be placed", () => {
    expect(parsePhoneEventLog(log, null)).toEqual([]);
  });

  test("isHeatLine", () => {
    expect(isHeatLine("03:03:10.000 heat: status 2")).toBe(true);
    expect(isHeatLine("03:03:10.000 stream: heat: x")).toBe(false);
  });
});

describe("phoneUtcOffsetMs", () => {
  test("the last line's time of day against the file's end time", () => {
    // 03:03:30.500 on the phone is 02:03:30.500 UTC: one hour ahead.
    expect(phoneUtcOffsetMs("03:03:30.500 stream: live", END)).toBe(3_600_000);
    expect(phoneUtcOffsetMs("21:03:31.000 stream: live", END)).toBe(-5 * 3_600_000);
    expect(phoneUtcOffsetMs("16:03:30.499 stream: live", END)).toBe(-10 * 3_600_000);
    expect(phoneUtcOffsetMs("15:03:30.500 stream: live", END)).toBe(13 * 3_600_000);
    expect(phoneUtcOffsetMs("no lines", END)).toBeNull();
  });
});

describe("countAppCrashes", () => {
  // The window the bundle covers: 01:00 to 03:00 UTC; the phone is UTC+1.
  const window = { fromMs: Date.UTC(2026, 11, 18, 1), toMs: Date.UTC(2026, 11, 18, 3) };
  const HOUR = 3_600_000;
  const exits = [
    "2026-12-18 03:30:00 crash, importance 100, status 0",
    "2026-12-18 03:40:00 native crash, importance 100, status 0, SIGSEGV",
    "2026-12-18 03:50:00 not responding (ANR), importance 100, status 0",
    "2026-12-18 03:55:00 user requested, importance 100, status 0, user said crash",
    "2026-12-18 03:56:00 low memory, importance 400, status 0",
    "2026-12-10 03:30:00 crash, importance 100, status 0",
    "2026-12-18 05:30:00 crash, importance 100, status 0",
  ].join("\n");

  test("crash, native crash and ANR inside the window, by the reason token only", () => {
    expect(countAppCrashes(exits, null, window, HOUR)).toBe(3);
  });

  test("the same lines with the phone in UTC: the 03:30-03:50 ones are outside", () => {
    expect(countAppCrashes(exits, null, window, 0)).toBe(0);
  });

  test("a crash report file counts as one only when it overlaps the window", () => {
    expect(countAppCrashes("no exits recorded", { from_ms: window.fromMs + 60_000, to_ms: window.fromMs + 60_000 }, window, HOUR)).toBe(1);
    expect(countAppCrashes("no exits recorded", { from_ms: window.fromMs - 9 * 86_400_000, to_ms: window.fromMs - 86_400_000 }, window, HOUR)).toBe(0);
    expect(countAppCrashes(null, null, window, HOUR)).toBe(0);
  });
});
