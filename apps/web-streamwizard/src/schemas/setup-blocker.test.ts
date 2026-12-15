import { describe, expect, it } from "bun:test";
import { setupBlockerAnswerSchema } from "./setup-blocker";

describe("setupBlockerAnswerSchema", () => {
  it("accepts a listed answer", () => {
    expect(setupBlockerAnswerSchema.parse({ answer: "stuck_in_obs" })).toEqual({ answer: "stuck_in_obs", details: null });
  });

  it("keeps trimmed details only for the answers that ask for them", () => {
    expect(setupBlockerAnswerSchema.parse({ answer: "not_obs", details: "  Streamlabs " })).toEqual({
      answer: "not_obs",
      details: "Streamlabs",
    });
    expect(setupBlockerAnswerSchema.parse({ answer: "no_time", details: "sneaky" })).toEqual({
      answer: "no_time",
      details: null,
    });
    expect(setupBlockerAnswerSchema.parse({ answer: "other", details: "   " })).toEqual({ answer: "other", details: null });
  });

  it("refuses unknown answers and overlong details", () => {
    expect(setupBlockerAnswerSchema.safeParse({ answer: "free_pizza" }).success).toBe(false);
    expect(setupBlockerAnswerSchema.safeParse({ answer: "other", details: "x".repeat(301) }).success).toBe(false);
    expect(setupBlockerAnswerSchema.safeParse("stuck_in_obs").success).toBe(false);
  });
});
