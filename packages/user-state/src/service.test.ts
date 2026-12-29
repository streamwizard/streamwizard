import { describe, expect, test } from "bun:test";
import { channelSettings, type UserStateDefinition } from "./service";

const made = (resetValue: unknown, allowNegative = false): UserStateDefinition => ({
  key: "deaths",
  resetPolicy: "never",
  resetValue,
  resetGraceSeconds: 900,
  allowNegative,
});

describe("channelSettings", () => {
  test("a value made in the app keeps the kind it was made as, also while it isn't there", () => {
    expect([3, null, undefined].map((current) => channelSettings(made(0), current).type)).toEqual(["number", "number", "number"]);
    expect(["hi", null].map((current) => channelSettings(made(""), current).type)).toEqual(["text", "text"]);
    expect([true, null].map((current) => channelSettings(made(false), current).type)).toEqual(["boolean", "boolean"]);
  });

  test("a widget's own value takes any kind", () => {
    expect(channelSettings(undefined, 3)).toEqual({ type: null, allowNegative: true });
    expect(channelSettings(made({ m: 0 }), { m: 12 }).type).toBeNull();
    // Settings without a start value have 0, whatever the widget saved.
    expect(channelSettings(made(0), "hi").type).toBeNull();
  });

  test("passes on if it can go below 0", () => {
    expect([true, false].map((allowed) => channelSettings(made(0, allowed), 1).allowNegative)).toEqual([true, false]);
  });
});
