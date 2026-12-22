import { describe, expect, it } from "bun:test";
import { asScheduleFailureCode, scheduleFailureReason } from "./schedule-failure";

describe("scheduleFailureReason", () => {
  it("names what the checks found, up to five", () => {
    const problems = ["Pick a cover image.", "Add at least one author."];
    expect(scheduleFailureReason("not_ready", problems)).toBe(
      "It doesn't pass the checks anymore. Pick a cover image. Add at least one author.",
    );
    expect(scheduleFailureReason("not_ready", Array(7).fill("Fix it."))).toBe(
      "It doesn't pass the checks anymore. Fix it. Fix it. Fix it. Fix it. Fix it. Plus 2 more on the Checks tab.",
    );
    // From before the problems were kept.
    expect(scheduleFailureReason("not_ready", [])).toContain("The Checks tab shows what to fix.");
    expect(scheduleFailureReason("temporary", problems)).not.toContain("cover");
  });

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
