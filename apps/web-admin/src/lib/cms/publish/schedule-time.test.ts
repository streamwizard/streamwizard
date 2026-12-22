import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  defaultScheduleTime,
  latestScheduleTime,
  readScheduleTime,
  toLocalInputValue,
} from "@/lib/cms/publish/schedule-time";

const HOME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Runs a suite as if the admin's computer is in that zone. */
function inZone(timeZone: string, suite: () => void) {
  describe(timeZone, () => {
    beforeAll(() => {
      process.env.TZ = timeZone;
    });
    afterAll(() => {
      process.env.TZ = HOME_ZONE;
    });
    suite();
  });
}

const read = (value: string, now: string, current?: string) =>
  readScheduleTime(value, new Date(now), current ? new Date(current) : null);
const SUMMER = "2026-09-01T10:00:00Z";
const WINTER = "2027-01-15T10:00:00Z";

for (const zone of ["Europe/Amsterdam", "America/New_York", "UTC"]) {
  inZone(zone, () => {
    it("round-trips through the datetime-local format", () => {
      const date = new Date(2026, 9, 20, 9, 5);
      expect(toLocalInputValue(date)).toBe("2026-10-20T09:05");
      expect(read("2026-10-20T09:05", SUMMER)).toEqual({ moment: date, error: null });
    });

    it("suggests the top of the hour after next", () => {
      expect(toLocalInputValue(defaultScheduleTime(new Date(2026, 9, 20, 9, 41)))).toBe("2026-10-20T11:00");
    });

    it("refuses empty or garbled values", () => {
      for (const value of ["", "tomorrow", "2026-10-20", "2026-10-20T25:00", "2026-10-20T10:60"]) {
        expect(read(value, SUMMER)).toEqual({ moment: null, error: "Fill in a date and time that exist." });
      }
    });

    it("refuses a day the month doesn't have", () => {
      for (const value of ["2027-02-30T09:00", "2027-02-29T09:00", "2027-04-31T09:00", "2027-13-01T09:00"]) {
        expect(read(value, SUMMER)).toEqual({ moment: null, error: "That date doesn't exist. Pick another one." });
      }
      expect(read("2028-02-29T09:00", "2027-06-01T10:00:00Z").error).toBeNull();
    });

    it("refuses a time that has passed, such as a year still being typed", () => {
      for (const value of ["2026-08-31T09:00", "0002-10-20T09:00", "0202-10-20T09:00"]) {
        expect(read(value, SUMMER)).toEqual({ moment: null, error: "That time has passed. Pick a later one." });
      }
    });

    it("refuses more than a year ahead", () => {
      const now = new Date(SUMMER);
      const latest = latestScheduleTime(now);
      expect(readScheduleTime(toLocalInputValue(latest), now).moment).toEqual(latest);
      for (const value of [toLocalInputValue(new Date(latest.getTime() + 60_000)), "2072-10-20T09:00"]) {
        expect(readScheduleTime(value, now)).toEqual({
          moment: null,
          error: "That's more than a year away. Check the date.",
        });
      }
    });

    it("keeps a time that wasn't changed, to the second", () => {
      const current = "2026-10-20T07:05:42.000Z";
      expect(read(toLocalInputValue(new Date(current)), SUMMER, current).moment?.toISOString()).toBe(current);
    });
  });
}

const CLOCK_CHANGES = [
  {
    zone: "Europe/Amsterdam",
    spring: "2027-03-28",
    // 02:30 the day the clock goes back, in summer time and an hour later in winter time.
    autumn: "2026-10-25T02:30",
    twice: ["2026-10-25T00:30:00.000Z", "2026-10-25T01:30:00.000Z"],
    afterAutumn: { value: "2026-10-25T03:30", moment: "2026-10-25T02:30:00.000Z" },
  },
  {
    zone: "America/New_York",
    spring: "2027-03-14",
    autumn: "2026-11-01T01:30",
    twice: ["2026-11-01T05:30:00.000Z", "2026-11-01T06:30:00.000Z"],
    afterAutumn: { value: "2026-11-01T02:30", moment: "2026-11-01T07:30:00.000Z" },
  },
] as const;

for (const { zone, spring, autumn, twice, afterAutumn } of CLOCK_CHANGES) {
  inZone(zone, () => {
    it("refuses the hour the clock skips in spring", () => {
      for (const time of ["02:00", "02:30", "02:59"]) {
        expect(read(`${spring}T${time}`, WINTER)).toEqual({
          moment: null,
          error: `The clock skips ${time} that night. Pick an earlier or later time.`,
        });
      }
      expect(read(`${spring}T01:59`, WINTER).error).toBeNull();
      expect(read(`${spring}T03:00`, WINTER).error).toBeNull();
    });

    it("saves a time in the repeated autumn hour again without moving it", () => {
      for (const current of twice) {
        expect(toLocalInputValue(new Date(current))).toBe(autumn);
        expect(read(autumn, SUMMER, current).moment?.toISOString()).toBe(current);
      }
    });

    it("reads a changed time as the new one", () => {
      expect(read(afterAutumn.value, SUMMER, twice[1]).moment?.toISOString()).toBe(afterAutumn.moment);
      expect(read(autumn, SUMMER).moment?.toISOString()).toBe(twice[0]);
    });
  });
}

inZone("UTC", () => {
  it("has no skipped hour", () => {
    expect(read("2027-03-28T02:30", WINTER).moment?.toISOString()).toBe("2027-03-28T02:30:00.000Z");
  });
});
