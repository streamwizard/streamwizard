import { describe, expect, test } from "bun:test";
import { countAppCrashes, isHeatLine, parsePhoneEventLog } from "./phone-events";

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

describe("countAppCrashes", () => {
  test("counts crash, native crash and ANR exits", () => {
    const exits = ["12:00:00 crash, importance 100", "12:01:00 native crash, importance 100", "12:02:00 not responding (ANR), importance 100", "12:03:00 user requested"].join("\n");
    expect(countAppCrashes(exits, false)).toBe(3);
  });
  test("a crash report counts as at least one", () => {
    expect(countAppCrashes("no exits recorded", true)).toBe(1);
    expect(countAppCrashes(null, false)).toBe(0);
  });
});
