import { describe, expect, it } from "bun:test";
import { asScheduleFailureCode, scheduleFailureReason } from "./schedule-failure";

describe("scheduleFailureReason", () => {
  it("explains a known code", () => {
    expect(scheduleFailureReason("no_author")).toBe("It doesn't have an author. Add one first.");
  });

  it("never passes database text on", () => {
    const text = 'duplicate key value violates unique constraint "cms_content_published_slug_key"';
    expect(scheduleFailureReason(text)).toBe("Something went wrong on our side.");
    expect(asScheduleFailureCode(text)).toBe("unknown");
    expect(asScheduleFailureCode("toString")).toBe("unknown");
    expect(asScheduleFailureCode(null)).toBe("unknown");
  });
});
