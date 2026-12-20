import { describe, expect, test } from "bun:test";
import { nextScheduleTime, zonedInstant, describeSchedule, isScheduleDue, localClock, ScheduleSchema } from "./schedule";

describe("schedules", () => {
  test("the clock is the streamer's own, across a date line", () => {
    // 2026-12-18 19:05 UTC is Friday 20:05 in Amsterdam and Saturday 06:05 in Sydney.
    const now = new Date("2026-12-18T19:05:30Z");
    expect(localClock(now, "Europe/Amsterdam")).toEqual({ weekday: 5, time: "20:05", date: "2026-12-18" });
    expect(localClock(now, "Australia/Sydney")).toEqual({ weekday: 6, time: "06:05", date: "2026-12-19" });
  });

  test("due only on a picked day, in the set minute", () => {
    const friday = { days: [5], time: "20:05", timeZone: "Europe/Amsterdam" };
    expect(isScheduleDue(friday, new Date("2026-12-18T19:05:59Z"))).toBe(true);
    expect(isScheduleDue(friday, new Date("2026-12-18T19:06:00Z"))).toBe(false);
    expect(isScheduleDue({ ...friday, days: [4] }, new Date("2026-12-18T19:05:00Z"))).toBe(false);
  });

  test("settings are checked: days, a 24-hour time and a real timezone", () => {
    expect(ScheduleSchema.safeParse({ days: [1], time: "09:30", timeZone: "Europe/Amsterdam" }).success).toBe(true);
    expect(ScheduleSchema.safeParse({ days: [], time: "09:30", timeZone: "UTC" }).success).toBe(false);
    expect(ScheduleSchema.safeParse({ days: [1], time: "24:00", timeZone: "UTC" }).success).toBe(false);
    expect(ScheduleSchema.safeParse({ days: [1], time: "09:30", timeZone: "Mars/Olympus" }).success).toBe(false);
  });

  test("described in words, Monday first", () => {
    expect(describeSchedule({ days: [5, 1, 3], time: "20:00" })).toBe("Mon, Wed and Fri at 20:00");
    expect(describeSchedule({ days: [0, 1, 2, 3, 4, 5, 6], time: "09:30" })).toBe("Every day at 09:30");
    expect(describeSchedule({ days: [0], time: "12:00" })).toBe("Sun at 12:00");
  });
});

describe("schedule times", () => {
  test("a wall-clock time in a zone becomes the right instant, summer and winter", () => {
    expect(zonedInstant("2026-12-20", "20:00", "Europe/Amsterdam").toISOString()).toBe("2026-12-20T19:00:00.000Z");
    expect(zonedInstant("2026-07-01", "20:00", "Europe/Amsterdam").toISOString()).toBe("2026-07-01T18:00:00.000Z");
    expect(zonedInstant("2026-12-20", "20:00", "America/New_York").toISOString()).toBe("2026-12-21T01:00:00.000Z");
  });

  test("the next time is the first picked day still ahead", () => {
    // Sunday 2026-12-20, 21:00 in Amsterdam.
    const now = new Date("2026-12-20T20:00:00.000Z");
    const schedule = { days: [0, 1], time: "20:00", timeZone: "Europe/Amsterdam" };
    expect(nextScheduleTime(schedule, now).toISOString()).toBe("2026-12-21T19:00:00.000Z");
    expect(nextScheduleTime({ ...schedule, time: "22:00" }, now).toISOString()).toBe("2026-12-20T21:00:00.000Z");
    expect(nextScheduleTime({ ...schedule, days: [0] }, now).toISOString()).toBe("2026-12-27T19:00:00.000Z");
  });
});
