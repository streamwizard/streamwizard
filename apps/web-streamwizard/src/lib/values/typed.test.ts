import { describe, expect, test } from "bun:test";
import { isBelowZero, startValue, typedLike } from "./typed";

describe("typedLike", () => {
  test("a counter stays a number", () => {
    expect(typedLike(7, " 12 ")).toEqual({ ok: true, value: 12 });
    expect(typedLike(7, "")).toEqual({ ok: true, value: 0 });
    expect(typedLike(7, "5 deaths").ok).toBe(false);
  });

  test("text stays text, also when it looks like a number", () => {
    expect(typedLike("Minecraft", "1942")).toEqual({ ok: true, value: "1942" });
    expect(typedLike("Minecraft", "")).toEqual({ ok: true, value: "" });
  });

  test("true or false, and a widget's own format, only take the same kind", () => {
    expect(typedLike(true, "false")).toEqual({ ok: true, value: false });
    expect(typedLike(true, "nope").ok).toBe(false);
    expect(typedLike({ m: 1 }, '{"m":2}')).toEqual({ ok: true, value: { m: 2 } });
    expect(typedLike({ m: 1 }, "").ok).toBe(false);
    expect(typedLike(["a"], '{"m":2}').ok).toBe(false);
  });
});

test("isBelowZero only counts numbers", () => {
  expect([-1, -0.5, 0, 3, "-1", null].map(isBelowZero)).toEqual([true, true, false, false, false, false]);
});

describe("startValue", () => {
  test("keeps the start value a widget set", () => {
    expect(startValue({ m: 812, streamId: "1" }, { m: 0 })).toEqual({ m: 0 });
    expect(startValue(null, { m: 0 })).toEqual({ m: 0 });
    expect(startValue(3, 10)).toBe(10);
  });

  test("is empty of the value's own kind otherwise", () => {
    expect(startValue(3, undefined)).toBe(0);
    expect(startValue("x", undefined)).toBe("");
    expect(startValue("x", 0)).toBe("");
    expect(startValue({ m: 1 }, undefined)).toEqual({});
  });
});
