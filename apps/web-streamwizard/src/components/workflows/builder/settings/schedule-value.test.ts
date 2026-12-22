import { describe, expect, test } from "bun:test";
import { readSchedule, timeZoneOptions } from "./schedule-value";

const ZONE = "Europe/Amsterdam";

describe("a stored schedule in the form", () => {
  test("a schedule saved in UTC shows as UTC, wherever it's opened", () => {
    const saved = { days: [1], time: "20:00", timeZone: "UTC" };
    expect(readSchedule(saved, ZONE)).toEqual(saved);
  });

  test("a schedule that was never filled in proposes the streamer's own timezone", () => {
    expect(readSchedule(undefined, ZONE)).toEqual({ days: [], time: "20:00", timeZone: ZONE });
    expect(readSchedule({ days: [1, 2], time: "09:00" }, ZONE)).toEqual({ days: [1, 2], time: "09:00", timeZone: ZONE });
  });
});

describe("the timezones to pick from", () => {
  const values = (current: string) => timeZoneOptions(current).map((option) => option.value);

  test("UTC can be picked, and is listed once", () => {
    expect(values(ZONE).filter((zone) => zone === "UTC")).toHaveLength(1);
    expect(values("UTC").filter((zone) => zone === "UTC")).toHaveLength(1);
  });

  test("a stored zone the browser doesn't list still shows", () => {
    expect(values("Etc/GMT+5")).toContain("Etc/GMT+5");
  });
});
