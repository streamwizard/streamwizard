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

describe("when the clocks change", () => {
  const everyDay = [0, 1, 2, 3, 4, 5, 6];

  /** The minutes from `from`, `hours` long, in which the schedule starts, asked once a minute like the engine's tick. */
  function starts(time: string, timeZone: string, from: string, hours: number, days = everyDay): string[] {
    const found: string[] = [];
    for (let minute = 0; minute < hours * 60; minute++) {
      const now = new Date(Date.parse(from) + minute * 60_000);
      if (isScheduleDue({ days, time, timeZone }, now)) found.push(now.toISOString().slice(0, 16));
    }
    return found;
  }

  test("Amsterdam: a skipped time starts at the first minute after the jump, a repeated one the first time", () => {
    // Sunday 2027-03-28 at 01:00 UTC, 02:00 becomes 03:00. Sunday 2027-10-31 at 01:00 UTC, 03:00 becomes 02:00.
    expect(starts("02:30", "Europe/Amsterdam", "2027-03-28T00:00Z", 26)).toEqual(["2027-03-28T01:00", "2027-03-29T00:30"]);
    expect(starts("02:30", "Europe/Amsterdam", "2027-10-31T00:00Z", 26)).toEqual(["2027-10-31T00:30", "2027-11-01T01:30"]);
    // Only on a day that's picked.
    expect(starts("02:30", "Europe/Amsterdam", "2027-03-28T00:00Z", 26, [1])).toEqual(["2027-03-29T00:30"]);
  });

  test("the edges of the skipped and the repeated hour", () => {
    const spring = (time: string) => starts(time, "Europe/Amsterdam", "2027-03-28T00:00Z", 3);
    expect(spring("01:59")).toEqual(["2027-03-28T00:59"]);
    expect(spring("02:00")).toEqual(["2027-03-28T01:00"]);
    expect(spring("02:59")).toEqual(["2027-03-28T01:00"]);
    expect(spring("03:01")).toEqual(["2027-03-28T01:01"]);
    const autumn = (time: string) => starts(time, "Europe/Amsterdam", "2027-10-30T23:00Z", 4);
    expect(autumn("01:59")).toEqual(["2027-10-30T23:59"]);
    expect(autumn("02:00")).toEqual(["2027-10-31T00:00"]);
    expect(autumn("02:59")).toEqual(["2027-10-31T00:59"]);
    expect(autumn("03:00")).toEqual(["2027-10-31T02:00"]);
  });

  test("New York", () => {
    // Sunday 2027-03-14 at 07:00 UTC, 02:00 becomes 03:00. Sunday 2027-11-07 at 06:00 UTC, 02:00 becomes 01:00.
    expect(starts("02:30", "America/New_York", "2027-03-14T06:00Z", 26)).toEqual(["2027-03-14T07:00", "2027-03-15T06:30"]);
    expect(starts("01:30", "America/New_York", "2027-11-07T05:00Z", 26)).toEqual(["2027-11-07T05:30", "2027-11-08T06:30"]);
  });

  test("Lord Howe Island, where the change is half an hour", () => {
    // Sunday 2027-10-03, 02:00 becomes 02:30. Sunday 2027-04-04, 02:00 becomes 01:30.
    expect(starts("02:15", "Australia/Lord_Howe", "2027-10-02T15:00Z", 26)).toEqual(["2027-10-02T15:30", "2027-10-03T15:15"]);
    expect(starts("01:45", "Australia/Lord_Howe", "2027-04-03T14:00Z", 26)).toEqual(["2027-04-03T14:45", "2027-04-04T15:15"]);
  });

  test("Tokyo, where the clocks never change", () => {
    expect(starts("02:30", "Asia/Tokyo", "2027-03-27T17:00Z", 26)).toEqual(["2027-03-27T17:30", "2027-03-28T17:30"]);
  });

  test("a time skipped by a jump over midnight belongs to the day before", () => {
    // Ittoqqortoormiit: Saturday 2027-03-27 at 23:00 becomes Sunday 00:00.
    expect(starts("23:30", "America/Scoresbysund", "2027-03-28T00:00Z", 2, [6])).toEqual(["2027-03-28T01:00"]);
    expect(starts("23:30", "America/Scoresbysund", "2027-03-28T00:00Z", 2, [0])).toEqual([]);
  });

  test("the next time counts calendar days, not 24 hours", () => {
    const next = (days: number[], time: string, now: string) => nextScheduleTime({ days, time, timeZone: "Europe/Amsterdam" }, new Date(now)).toISOString();
    // Saturday 23:30, before a Sunday of 23 hours.
    expect(next([0], "20:00", "2027-03-27T22:30:00Z")).toBe("2027-03-28T18:00:00.000Z");
    // Sunday 00:30, on a day of 25 hours.
    expect(next([1], "20:00", "2027-10-30T22:30:00Z")).toBe("2027-11-01T19:00:00.000Z");
  });

  test("the next time follows the same rule as the start", () => {
    for (const [timeZone, time, from] of [
      ["Europe/Amsterdam", "02:30", "2027-03-27T12:00Z"],
      ["Europe/Amsterdam", "02:30", "2027-10-30T12:00Z"],
      ["America/New_York", "02:30", "2027-03-13T12:00Z"],
      ["America/New_York", "01:30", "2027-11-06T12:00Z"],
      ["Australia/Lord_Howe", "02:15", "2027-10-02T12:00Z"],
      ["Australia/Lord_Howe", "01:45", "2027-04-03T12:00Z"],
    ] as const) {
      const schedule = { days: everyDay, time, timeZone };
      const first = nextScheduleTime(schedule, new Date(from));
      expect([timeZone, first.toISOString().slice(0, 16)]).toEqual([timeZone, ...starts(time, timeZone, from, 24)]);
      // From the start itself the next one is a day on, also between the two times a repeated one shows.
      expect(nextScheduleTime(schedule, first).getTime() - first.getTime()).toBeGreaterThan(22 * 3_600_000);
    }
  });
});
