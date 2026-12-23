import { afterAll, describe, expect, it } from "bun:test";
import { calendarDays, type CalendarEntry } from "./entries";
import { addDays, calendarHref, dayOf, dayTitle, momentsToLoad, PERIOD_DAYS, periodTitle, readFrom } from "./period";

const HOME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
afterAll(() => {
  process.env.TZ = HOME_ZONE;
});

// Far ahead, far behind, just behind, not a whole hour, and three that change the clock,
// one of them at midnight and one on the other half of the world.
const ZONES = [
  "UTC",
  "Pacific/Kiritimati",
  "Etc/GMT+12",
  "Atlantic/Cape_Verde",
  "Asia/Kathmandu",
  "Europe/Amsterdam",
  "Africa/Cairo",
  "Pacific/Auckland",
];

function inZone<T>(zone: string, run: () => T): T {
  process.env.TZ = zone;
  return run();
}

const entry = (at: string, more: Partial<CalendarEntry> = {}): CalendarEntry => ({
  id: at,
  type: "blog",
  title: at,
  kind: "scheduled",
  at,
  lateMinutes: null,
  reason: null,
  ...more,
});

const shown = (entries: CalendarEntry[], first: string, today: string) =>
  calendarDays(entries, first, today).map(({ day, entries: lines }) => [day, lines.map((line) => line.id)]);

describe("the day of a moment", () => {
  it("is the one on the clock of the person who looks", () => {
    const at = "2026-10-20T23:30:00+00:00";
    expect(ZONES.map((zone) => inZone(zone, () => dayOf(at)))).toEqual([
      "2026-10-20",
      "2026-10-21",
      "2026-10-20",
      "2026-10-20",
      "2026-10-21",
      "2026-10-21",
      "2026-10-21",
      "2026-10-21",
    ]);
  });

  it("changes exactly at midnight, also when the clock changes that day", () => {
    inZone("Europe/Amsterdam", () => {
      // 25 October 2026 has 25 hours there, 28 March 2027 has 23.
      const nights: [string, string][] = [
        ["2026-10-24T22:00:00Z", "2026-10-25"],
        ["2026-10-25T23:00:00Z", "2026-10-26"],
        ["2027-03-27T23:00:00Z", "2027-03-28"],
        ["2027-03-28T22:00:00Z", "2027-03-29"],
      ];
      for (const [midnight, day] of nights) {
        expect([dayOf(new Date(Date.parse(midnight) - 1)), dayOf(midnight)]).toEqual([addDays(day, -1), day]);
      }
    });
  });

  it("is right where the clock skips midnight itself", () => {
    // Cairo goes from 23:59 on 23 April to 01:00 on 24 April 2026.
    inZone("Africa/Cairo", () => {
      expect([dayOf("2026-04-23T21:59:59Z"), dayOf("2026-04-23T22:00:00Z")]).toEqual(["2026-04-23", "2026-04-24"]);
    });
  });
});

describe("calendarDays", () => {
  it("has the first and the last minute of the period, and nothing outside it", () => {
    for (const zone of ZONES) {
      inZone(zone, () => {
        const start = new Date(2026, 9, 10).getTime();
        const end = new Date(2026, 9, 10 + PERIOD_DAYS).getTime();
        const at = [start - 1, start, end - 1, end].map((ms) => new Date(ms).toISOString());
        expect(shown(at.map((iso) => entry(iso)), "2026-10-10", "2026-09-01")).toEqual([
          ["2026-10-10", [at[1]!]],
          [addDays("2026-10-10", PERIOD_DAYS - 1), [at[2]!]],
        ]);
      });
    }
  });

  it("orders a day by the moment, through the hour that comes twice", () => {
    inZone("Europe/Amsterdam", () => {
      const summer = "2026-10-25T00:30:00Z";
      const winter = "2026-10-25T01:30:00Z";
      expect(shown([entry(winter), entry(summer)], "2026-10-25", "2026-09-01")).toEqual([["2026-10-25", [summer, winter]]]);
    });
  });

  it("has today without anything on it, but only when it is in the period", () => {
    expect(shown([], "2026-10-20", "2026-10-20")).toEqual([["2026-10-20", []]]);
    expect(shown([], "2026-10-21", "2026-10-20")).toEqual([]);
    expect(shown([], addDays("2026-10-20", -PERIOD_DAYS), "2026-10-20")).toEqual([]);
  });

  it("keeps the last update of a post per day, next to its first publish", () => {
    inZone("UTC", () => {
      const line = (at: string, kind: CalendarEntry["kind"], id = "a") => entry(at, { id, kind });
      const days = calendarDays(
        [
          line("2026-10-20T08:00:00Z", "live"),
          line("2026-10-20T09:00:00Z", "updated"),
          line("2026-10-20T10:00:00Z", "updated", "b"),
          line("2026-10-20T11:00:00Z", "updated"),
          line("2026-10-21T09:00:00Z", "updated"),
        ],
        "2026-10-20",
        "2026-10-20",
      );
      expect(days.map(({ entries }) => entries.map(({ id, kind, at }) => `${id} ${kind} ${at.slice(11, 13)}`))).toEqual([
        ["a live 08", "b updated 10", "a updated 11"],
        ["a updated 09"],
      ]);
    });
  });
});

describe("momentsToLoad", () => {
  it("has the whole period of everyone, whatever day it is for them", () => {
    for (const now of ["2026-10-20T00:00:00Z", "2026-10-20T09:59:59Z", "2026-10-20T10:00:00Z", "2026-10-20T12:00:00Z", "2026-10-20T23:59:59Z"]) {
      for (const from of [null, "2026-10-01", "2027-03-20"]) {
        const loaded = momentsToLoad(from, Date.parse(now));
        for (const zone of ZONES) {
          inZone(zone, () => {
            const [year, month, day] = (from ?? dayOf(now)).split("-").map(Number) as [number, number, number];
            const start = new Date(year, month - 1, day).toISOString();
            const end = new Date(year, month - 1, day + PERIOD_DAYS).toISOString();
            expect([zone, loaded.from <= start, loaded.to >= end]).toEqual([zone, true, true]);
          });
        }
      }
    }
  });
});

describe("the address", () => {
  it("takes a day that exists, and nothing else", () => {
    expect(readFrom("2026-10-20")).toBe("2026-10-20");
    for (const value of [undefined, "", "2026-02-30", "2026-1-1", "9999-12-31", "0001-01-01", "today", ["2026-10-20"]]) {
      expect(readFrom(value)).toBeNull();
    }
  });

  it("is the plain one for the period that starts today", () => {
    expect(calendarHref("2026-10-20", "2026-10-20")).toBe("/content/calendar");
    expect(calendarHref("2026-09-22", "2026-10-20")).toBe("/content/calendar?from=2026-09-22");
  });
});

it("names a day the same in every zone", () => {
  for (const zone of ZONES) {
    inZone(zone, () => {
      const today = "2026-12-31";
      // With a year, one ICU version puts a comma after the weekday and another doesn't.
      const title = (day: string) => dayTitle(day, today).replace(",", "");
      expect(["2026-12-30", today, "2027-01-01", "2026-12-20"].map(title)).toEqual([
        "Yesterday · Wednesday 30 December",
        "Today · Thursday 31 December",
        "Tomorrow · Friday 1 January 2027",
        "Sunday 20 December",
      ]);
      expect(periodTitle("2026-12-23")).toMatch(/^23 Dec(ember)? 2026 to 19 Jan(uary)? 2027$/);
    });
  }
});
