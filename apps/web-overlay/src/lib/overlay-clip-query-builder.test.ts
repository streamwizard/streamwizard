import { describe, expect, it } from "bun:test";
import { getTimeWindowDates } from "./overlay-clip-query-builder";

describe("a custom time window", () => {
  it("includes the whole last day", () => {
    expect(getTimeWindowDates("custom", { start: "2026-12-01", end: "2026-12-20" })).toEqual({
      start: "2026-12-01T00:00:00.000Z",
      end: "2026-12-20T23:59:59.999Z",
    });
  });

  it("keeps an end that already has a time", () => {
    expect(getTimeWindowDates("custom", { end: "2026-12-20T12:00:00Z" }).end).toBe("2026-12-20T12:00:00.000Z");
  });

  it("leaves out a side that isn't set", () => {
    expect(getTimeWindowDates("custom", { start: "", end: "" })).toEqual({ start: undefined, end: undefined });
  });
});
