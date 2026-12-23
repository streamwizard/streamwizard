import { describe, expect, it } from "bun:test";
import { shouldReportError } from "./error-reports";

describe("shouldReportError", () => {
  const HOUR = 60 * 60_000;
  const collision = new Error("last: schema collision: cannot group float and integer types together");

  it("reports the first failure, then suppresses the same error within the hour", () => {
    expect(shouldReportError("staging", "test.repeat", collision, 0)).toBe(true);
    expect(shouldReportError("staging", "test.repeat", collision, 15_000)).toBe(false);
    expect(shouldReportError("staging", "test.repeat", collision, HOUR - 1)).toBe(false);
  });

  it("reports the same error again once the hour has passed", () => {
    expect(shouldReportError("staging", "test.hourly", collision, 0)).toBe(true);
    expect(shouldReportError("staging", "test.hourly", collision, HOUR)).toBe(true);
    expect(shouldReportError("staging", "test.hourly", collision, HOUR + 15_000)).toBe(false);
  });

  it("reports immediately when the error message changes", () => {
    expect(shouldReportError("staging", "test.change", collision, 0)).toBe(true);
    expect(shouldReportError("staging", "test.change", new Error("rule timed out"), 15_000)).toBe(true);
  });

  it("tracks each rule and env separately", () => {
    expect(shouldReportError("staging", "test.split", collision, 0)).toBe(true);
    expect(shouldReportError("prod", "test.split", collision, 0)).toBe(true);
    expect(shouldReportError("staging", "test.split-other", collision, 0)).toBe(true);
  });
});
