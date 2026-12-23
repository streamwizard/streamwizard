import { describe, expect, test } from "bun:test";
import { endOfPickedDay, planEndDay } from "./plan-expiry";

describe("plan end", () => {
  test("a picked day counts until it is over", () => {
    const end = new Date(endOfPickedDay("2026-12-23") ?? "");
    expect(end.getTime()).toBe(new Date(2026, 11, 24).getTime() - 1);
  });

  test("a picked day comes back as the same day", () => {
    expect(planEndDay(endOfPickedDay("2026-01-05"))).toBe("2026-01-05");
  });

  test("no day means no end, both ways", () => {
    expect(endOfPickedDay("")).toBeNull();
    expect(planEndDay(null)).toBe("");
  });
});
