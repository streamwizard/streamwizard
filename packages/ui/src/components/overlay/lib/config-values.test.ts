import { describe, expect, test } from "bun:test";
import { bool, clamped, clampInt, color, oneOf, text } from "./config-values";

const RANGE = { min: 1, max: 10 };

describe("stored widget config values", () => {
  test("keep a value of the right kind", () => {
    expect(color("#fff", "#000000")).toBe("#fff");
    expect(color("#A1b2C3", "#000000")).toBe("#A1b2C3");
    expect(bool(false, true)).toBe(false);
    expect(oneOf("b", ["a", "b"], "a")).toBe("b");
    expect(text("", 5, "fallback")).toBe("");
    expect(clamped(2.5, RANGE, 4)).toBe(2.5);
    expect(clampInt(2.5, RANGE, 4)).toBe(3);
  });

  test("give the fallback for anything else", () => {
    for (const wrong of [undefined, null, {}, [], Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(color(wrong, "#000000")).toBe("#000000");
      expect(bool(wrong, true)).toBe(true);
      expect(oneOf<string>(wrong, ["a", "b"], "a")).toBe("a");
      expect(text(wrong, 5, "fallback")).toBe("fallback");
      expect(clamped(wrong, RANGE, 4)).toBe(4);
      expect(clampInt(wrong, RANGE, 4)).toBe(4);
    }
    expect(color("#ffff", "#000000")).toBe("#000000");
    expect(color("red", "#000000")).toBe("#000000");
    expect(clampInt("3", RANGE, 4)).toBe(4);
  });

  test("move numbers into the range and cut text off", () => {
    expect([clamped(0.5, RANGE, 4), clamped(99, RANGE, 4)]).toEqual([1, 10]);
    expect([clampInt(0.4, RANGE, 4), clampInt(10.6, RANGE, 4)]).toEqual([1, 10]);
    expect(text("abcdef", 3, "")).toBe("abc");
  });
});
