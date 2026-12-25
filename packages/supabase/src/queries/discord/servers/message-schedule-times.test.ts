import { describe, expect, it } from "bun:test";
import { nextScheduleRun } from "./message-schedule-times";

const DAY = 1440;
const next = (nextRunAt: string, every: number | null, timezone: string, now: string) =>
  nextScheduleRun({ next_run_at: nextRunAt, every_minutes: every, timezone }, new Date(now))?.toISOString() ?? null;

/** The moments after `first`, each counted from the one before, as the bot does it. */
function run(first: string, every: number, timezone: string, times: number): string[] {
  const moments = [first];
  for (let n = 0; n < times; n++) {
    const last = moments.at(-1)!;
    moments.push(next(last, every, timezone, last)!);
  }
  return moments.slice(1);
}
const clock = (at: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(at));

describe("nextScheduleRun", () => {
  it("is the planned moment while that is still ahead", () => {
    expect(next("2027-03-01T19:00:00Z", DAY, "Europe/Amsterdam", "2027-03-01T18:59:59Z")).toBe(
      "2027-03-01T19:00:00.000Z",
    );
    expect(next("2027-03-01T19:00:00Z", null, "UTC", "2027-03-01T18:59:59Z")).toBe("2027-03-01T19:00:00.000Z");
  });

  it("is over after the one time of a message that goes out once", () => {
    expect(next("2027-03-01T19:00:00Z", null, "UTC", "2027-03-01T19:00:00Z")).toBeNull();
  });

  it("skips what was missed, and stays on its own rhythm", () => {
    // A week off, every second day.
    expect(next("2027-03-01T19:00:00Z", 2 * DAY, "UTC", "2027-03-08T20:00:00Z")).toBe("2027-03-09T19:00:00.000Z");
    expect(next("2027-03-01T19:00:00Z", 90, "UTC", "2027-03-01T22:10:00Z")).toBe("2027-03-01T23:30:00.000Z");
    // Right on one of its moments: that one is being sent now.
    expect(next("2027-03-01T19:00:00Z", 90, "UTC", "2027-03-01T20:30:00Z")).toBe("2027-03-01T22:00:00.000Z");
  });

  it("keeps 20:00 at 20:00 when summer time starts, in Amsterdam and in New York", () => {
    // 28 March 2027 and 14 March 2027: a day of 23 hours.
    expect(run("2027-03-27T19:00:00Z", DAY, "Europe/Amsterdam", 2)).toEqual([
      "2027-03-28T18:00:00.000Z",
      "2027-03-29T18:00:00.000Z",
    ]);
    expect(run("2027-03-14T01:00:00Z", DAY, "America/New_York", 2)).toEqual([
      "2027-03-15T00:00:00.000Z",
      "2027-03-16T00:00:00.000Z",
    ]);
  });

  it("keeps 20:00 at 20:00 when summer time ends, in Amsterdam and in New York", () => {
    // 31 October 2027 and 7 November 2027: a day of 25 hours.
    expect(run("2027-10-30T18:00:00Z", DAY, "Europe/Amsterdam", 2)).toEqual([
      "2027-10-31T19:00:00.000Z",
      "2027-11-01T19:00:00.000Z",
    ]);
    expect(run("2027-11-07T00:00:00Z", DAY, "America/New_York", 2)).toEqual([
      "2027-11-08T01:00:00.000Z",
      "2027-11-09T01:00:00.000Z",
    ]);
  });

  it("keeps its time over weeks, and when the bot was off during the change", () => {
    const moments = run("2027-10-15T18:00:00Z", 7 * DAY, "Europe/Amsterdam", 5);
    expect(moments.map((at) => clock(at, "Europe/Amsterdam"))).toEqual([
      "22/10/2027, 20:00",
      "29/10/2027, 20:00",
      "05/11/2027, 20:00",
      "12/11/2027, 20:00",
      "19/11/2027, 20:00",
    ]);
    expect(next("2027-03-20T19:00:00Z", DAY, "Europe/Amsterdam", "2027-04-02T18:30:00Z")).toBe(
      "2027-04-03T18:00:00.000Z",
    );
    // Half an hour before it: the hour that went away doesn't make it skip a day.
    expect(next("2027-03-20T19:00:00Z", DAY, "Europe/Amsterdam", "2027-04-02T17:30:00Z")).toBe(
      "2027-04-02T18:00:00.000Z",
    );
    expect(next("2027-10-20T18:00:00Z", DAY, "Europe/Amsterdam", "2027-11-02T18:30:00Z")).toBe(
      "2027-11-02T19:00:00.000Z",
    );
  });

  it("keeps a time that is skipped in spring: that day has none, the next one does", () => {
    // 02:30 doesn't exist on 28 March 2027.
    const moments = run("2027-03-26T01:30:00Z", DAY, "Europe/Amsterdam", 3);
    expect(moments.map((at) => clock(at, "Europe/Amsterdam"))).toEqual([
      "27/03/2027, 02:30",
      "29/03/2027, 02:30",
      "30/03/2027, 02:30",
    ]);
    // Every 52 weeks it is that Sunday six times in a row.
    const yearly = run("2023-04-02T00:30:00Z", 364 * DAY, "Europe/London", 1);
    expect(yearly.map((at) => clock(at, "Europe/London"))).toEqual(["24/03/2030, 01:30"]);
  });

  it("sends a time that comes twice in autumn once", () => {
    // 02:30 is at 00:30 and at 01:30 UTC on 31 October 2027.
    expect(run("2027-10-30T00:30:00Z", DAY, "Europe/Amsterdam", 2)).toEqual([
      "2027-10-31T01:30:00.000Z",
      "2027-11-01T01:30:00.000Z",
    ]);
    expect(run("2027-10-31T00:30:00Z", DAY, "Europe/Amsterdam", 1)).toEqual(["2027-11-01T01:30:00.000Z"]);
  });

  it("counts the hours that pass for anything but whole days", () => {
    expect(run("2027-03-27T19:00:00Z", 720, "Europe/Amsterdam", 3)).toEqual([
      "2027-03-28T07:00:00.000Z",
      "2027-03-28T19:00:00.000Z",
      "2027-03-29T07:00:00.000Z",
    ]);
  });
});
