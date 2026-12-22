import { describe, expect, it } from "bun:test";
import { formatLocalTime, type TimeFormat } from "@/lib/local-time";

const NOW = Date.parse("2026-10-21T12:00:00Z");
const TIME = "2026-10-20T07:05:12Z";
// Without commas: whether one follows the weekday depends on the runtime's date library.
const format = (iso: string, as: TimeFormat, timeZone: string) =>
  formatLocalTime(iso, as, { now: NOW, timeZone }).replaceAll(",", "");

describe("formatLocalTime", () => {
  it("writes every format in the given zone", () => {
    const expected: [TimeFormat, string, string][] = [
      ["full", "20 Oct 2026 09:05", "20 Oct 2026 07:05"],
      ["short", "20 Oct 09:05", "20 Oct 07:05"],
      ["seconds", "20 Oct 09:05:12", "20 Oct 07:05:12"],
      ["weekday", "Tue 20 Oct 09:05", "Tue 20 Oct 07:05"],
      ["date", "20 Oct 2026", "20 Oct 2026"],
      ["day", "20 October 2026", "20 October 2026"],
      ["monthDay", "20 Oct", "20 Oct"],
      ["clock", "09:05", "07:05"],
      ["clockSeconds", "09:05:12", "07:05:12"],
    ];
    for (const [as, amsterdam, utc] of expected) {
      expect(format(TIME, as, "Europe/Amsterdam")).toBe(amsterdam);
      expect(format(TIME, as, "UTC")).toBe(utc);
    }
  });

  it("follows the clock change", () => {
    expect(format("2026-10-25T00:59:00Z", "short", "Europe/Amsterdam")).toBe("25 Oct 02:59");
    expect(format("2026-10-25T01:00:00Z", "short", "Europe/Amsterdam")).toBe("25 Oct 02:00");
    expect(format("2026-03-29T00:59:00Z", "short", "Europe/Amsterdam")).toBe("29 Mar 01:59");
    expect(format("2026-03-29T01:00:00Z", "short", "Europe/Amsterdam")).toBe("29 Mar 03:00");
  });

  it("names the year when it isn't this one", () => {
    expect(format("2027-10-20T07:05:00Z", "weekday", "UTC")).toBe("Wed 20 Oct 2027 07:05");
    expect(format("2025-10-20T07:05:00Z", "short", "UTC")).toBe("20 Oct 2025 07:05");
    expect(format("2025-08-20T07:05:00Z", "relative", "UTC")).toBe("20 Aug 2025");
    expect(format("2025-10-20T07:05:00Z", "clock", "UTC")).toBe("07:05");
  });

  it("goes by the reader's year at new year", () => {
    const newYearsEve = "2026-12-31T23:30:00Z";
    expect(format(newYearsEve, "short", "UTC")).toBe("31 Dec 23:30");
    expect(format(newYearsEve, "short", "Europe/Amsterdam")).toBe("1 Jan 2027 00:30");
  });

  it("counts back from now, then gives the date", () => {
    const ago = (ms: number) => format(new Date(NOW - ms).toISOString(), "relative", "UTC");
    expect(ago(30_000)).toBe("just now");
    expect(ago(5 * 60_000)).toBe("5m ago");
    expect(ago(3 * 3_600_000)).toBe("3h ago");
    expect(ago(2 * 86_400_000)).toBe("2d ago");
    expect(ago(20 * 86_400_000)).toBe("1 Oct");
  });

  it("doesn't throw on a time it can't read", () => {
    for (const as of ["full", "clock", "relative"] as const) expect(format("soon", as, "UTC")).toBe("Invalid Date");
  });
});
