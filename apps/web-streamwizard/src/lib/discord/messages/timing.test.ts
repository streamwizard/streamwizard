import { describe, expect, test } from "bun:test";
import { nextScheduleRun } from "@repo/supabase/queries/discord/servers/message-schedule-times";
import { describeMoment, describeTiming, firstRun, isSameTiming, type MessageTiming, REPEATS, timesOfDay, timingOf } from "./timing";

const ZONE = "Europe/Amsterdam";
const DAY = 1440;
const WEEK = 7 * DAY;
// A Wednesday, 15:00 in Amsterdam.
const NOW = new Date("2026-11-04T14:00:00Z");
const timing = (more: Partial<MessageTiming> = {}): MessageTiming => ({ everyMinutes: DAY, weekday: 5, date: "2026-11-06", time: "20:00", timeZone: ZONE, ...more });
const first = (more: Partial<MessageTiming>, now = NOW) => firstRun(timing(more), now)?.toISOString();

describe("the first time a message goes out", () => {
  test("is the next time their own clock shows it", () => {
    expect(first({})).toBe("2026-11-04T19:00:00.000Z");
    expect(first({ time: "09:00" })).toBe("2026-11-05T08:00:00.000Z");
    expect(first({ timeZone: "America/New_York" })).toBe("2026-11-05T01:00:00.000Z");
  });

  test("falls on the picked day for a number of weeks", () => {
    expect(first({ everyMinutes: WEEK })).toBe("2026-11-06T19:00:00.000Z");
    expect(first({ everyMinutes: 2 * WEEK, weekday: 3, time: "14:00" })).toBe("2026-11-11T13:00:00.000Z");
  });

  test("of a number of hours doesn't wait for the picked time to come", () => {
    expect(first({ everyMinutes: 60, time: "20:30" })).toBe("2026-11-04T14:30:00.000Z");
    expect(first({ everyMinutes: 360, time: "20:00" })).toBe("2026-11-04T19:00:00.000Z");
    expect(first({ everyMinutes: 360, time: "03:00" })).toBe("2026-11-04T20:00:00.000Z");
    expect(timesOfDay({ everyMinutes: 360, time: "20:15" })).toBe("02:15, 08:15, 14:15 and 20:15");
    expect(timesOfDay({ everyMinutes: 720, time: "20:00" })).toBe("08:00 and 20:00");
    expect([60, DAY, null].map((everyMinutes) => timesOfDay({ everyMinutes, time: "20:00" }))).toEqual(["", "", ""]);
  });

  test("is the picked date for only once, and none when that has passed", () => {
    expect(first({ everyMinutes: null })).toBe("2026-11-06T19:00:00.000Z");
    expect(first({ everyMinutes: null, date: "2026-11-04", time: "14:59" })).toBeUndefined();
    // Two digits typed for the year.
    for (const date of ["2026-11-03", "0026-11-06", "0001-01-01"]) expect(first({ everyMinutes: null, date })).toBeUndefined();
  });

  test("doesn't start on a day whose clock skips the time, so the later ones keep it", () => {
    const night = new Date("2027-03-27T12:00:00Z");
    const at = firstRun(timing({ time: "02:30" }), night);
    expect(at?.toISOString()).toBe("2027-03-29T00:30:00.000Z");
    expect(nextScheduleRun({ next_run_at: at!.toISOString(), every_minutes: DAY, timezone: ZONE }, at!)?.toISOString()).toBe("2027-03-30T00:30:00.000Z");
  });
});

test("a stored time comes back as what was picked", () => {
  for (const everyMinutes of [DAY, WEEK, 2 * WEEK, null]) {
    const picked = timing({ everyMinutes, weekday: 5 });
    const stored = { every_minutes: everyMinutes, timezone: ZONE, next_run_at: firstRun(picked, NOW)!.toISOString() };
    expect([everyMinutes, isSameTiming(timingOf(stored), picked)]).toEqual([everyMinutes, true]);
  }
  expect(isSameTiming(timing({ everyMinutes: WEEK }), timing({ everyMinutes: WEEK, weekday: 1 }))).toBe(false);
  expect(isSameTiming(timing(), timing({ time: "20:30" }))).toBe(false);
  expect(isSameTiming(timing({ everyMinutes: null }), timing({ everyMinutes: null, date: "2026-11-07" }))).toBe(false);
});

test("is told in plain words", () => {
  expect(REPEATS.map(({ everyMinutes }) => describeTiming(timing({ everyMinutes })))).toEqual([
    "Every hour",
    "Every 2 hours",
    "Every 3 hours",
    "Every 4 hours",
    "Every 6 hours",
    "Every 8 hours",
    "Every 12 hours",
    "Every day at 20:00",
    "Every Friday at 20:00",
    "Every 2 weeks on Friday at 20:00",
    "Only once",
  ]);
  expect(describeMoment("2026-11-06T19:00:00Z", ZONE)).toBe("Fri 6 Nov, 20:00");
});
