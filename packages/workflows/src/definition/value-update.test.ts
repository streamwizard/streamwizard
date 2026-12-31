import { describe, expect, test } from "bun:test";
import type { Update } from "../catalog/state";
import { amountOf, changedTo, nextValue, outputValue, testChanges, type ValueSettings, viewerIdOf } from "./value-update";

const scope = { event: { from: { id: "42", name: "true" }, gift: true, bits: 5 } };
const any: ValueSettings = { type: null, allowNegative: true };
const set = (value: string): Update => ({ action: "set", value });

describe("changedTo", () => {
  test("a channel value of any kind keeps plain numbers as numbers, and a typed word as text", () => {
    expect(["5", "-2.5", "007", "1e5", "", "true", "yes"].map((v) => changedTo(set(v), scope, null))).toEqual([5, -2.5, "007", "1e5", "", "true", "yes"]);
  });

  test("only a real yes or no is copied as one: a viewer called \"true\" is a name", () => {
    expect(changedTo(set("{{ event.gift }}"), scope, null)).toBe(true);
    expect(changedTo(set("{{ event.from.name }}"), scope, null)).toBe("true");
    expect(changedTo(set("Gift: {{ event.gift }}"), scope, null)).toBe("Gift: Yes");
  });

  test("a text stays text, whatever goes in", () => {
    expect(["42", "true", "{{ event.gift }}"].map((v) => changedTo(set(v), scope, "text"))).toEqual(["42", "true", "Yes"]);
  });

  test("a yes or no takes the word in any case, and nothing else", () => {
    expect(["Yes", "no", "TRUE", "{{ event.gift }}"].map((v) => changedTo(set(v), scope, "boolean"))).toEqual([true, false, true, true]);
    expect(() => changedTo(set("maybe"), scope, "boolean")).toThrow("Yes or No");
    expect(() => changedTo({ action: "yes", value: "" }, scope, "number")).toThrow("isn't a Yes or No");
    expect(() => changedTo(set("lots"), scope, "number")).toThrow("is a number");
  });
});

describe("amountOf", () => {
  const amount = (action: "add" | "take", value: string, typed = "") => amountOf({ action, value }, { event: { firstWord: typed, bits: 5 } });

  test("counts up for Increase and down for Decrease, also with a variable", () => {
    expect([amount("add", "{{ event.firstWord }}", "12"), amount("take", "{{ event.firstWord }}", "12"), amount("take", "{{ event.bits }}")]).toEqual([12, -12, -5]);
    expect(amount("take", "{{ event.firstWord }}", "0")).toBe(0);
  });

  test("a variable below 0 is refused, for Increase and for Decrease", () => {
    for (const typed of ["-5", "-0.5", " -1e6 "]) {
      expect(() => amount("take", "{{ event.firstWord }}", typed)).toThrow("needs a number of 0 or more");
      expect(() => amount("add", "{{ event.firstWord }}", typed)).toThrow("needs a number of 0 or more");
    }
  });

  test("a number below 0 that the streamer filled in keeps working", () => {
    expect([amount("add", "-5"), amount("take", "-5")]).toEqual([-5, 5]);
  });
});

describe("nextValue", () => {
  const next = (action: Update["action"], value: string, current: unknown, settings = any) => nextValue({ action, value }, scope, current, settings);

  test("adds like the database: from 0, in decimals, and never below 0 when that's off", () => {
    expect(next("add", "2.2", 1.1)).toBe(3.3);
    expect(next("take", "{{ event.bits }}", null)).toBe(-5);
    expect(next("take", "5", 2, { type: "number", allowNegative: false })).toBe(0);
    expect(next("set", "-3", 2, { type: null, allowNegative: false })).toBe(0);
    expect(() => next("add", "1", true)).toThrow("isn't a number");
    expect(() => next("add", "{{ event.from.name }}", 1)).toThrow("needs a number");
  });

  test("flips a yes or no only, and nothing yet counts as No", () => {
    expect([null, false, true].map((current) => next("flip", "", current))).toEqual([true, true, false]);
    expect(() => next("flip", "", 3)).toThrow("isn't a Yes or No");
  });
});

test("a value too long for an output is cut without half an emoji", () => {
  const start = "x".repeat(999);
  expect(outputValue(`${start}\u{1F389}`)).toBe(start);
  // A list a widget keeps goes as JSON text: ["xxx...
  expect(outputValue([`${start.slice(2)}\u{1F389}`])).toBe(`["${start.slice(2)}`);
});

test("whose value: the field, or the event's viewer", () => {
  expect(viewerIdOf("", scope, "7")).toBe("7");
  expect(viewerIdOf("{{ event.from.id }}", scope, "7")).toBe("42");
  expect(viewerIdOf("{{ event.from.name }}", scope, "7")).toBeNull();
});

test("a test run's changes are those of the steps before, in order, without skipped ones", () => {
  const node = (id: string, type: string, config: Record<string, unknown>) => ({ id, type, config });
  const nodes = [
    node("t", "twitch.raid", {}),
    node("a", "state.channel_update", { key: "open", action: "flip" }),
    node("b", "state.viewer_update", { key: "points", viewerId: "{{ event.from.id }}", action: "add", value: "1" }),
    node("c", "state.viewer_update", { key: "points", viewerId: "", action: "add", value: "1" }),
    node("d", "state.channel_remove", { key: "open" }),
    node("e", "state.channel_update", { key: "later", action: "flip" }),
  ];
  const edges = nodes.slice(1).map((n, i) => ({ from: nodes[i]?.id ?? "", to: n.id, kind: "next" as const }));
  const def = { schemaVersion: 1 as const, nodes, edges };
  const steps = { a: { value: false }, b: { value: 3 }, c: { value: null } };
  expect(testChanges(def, "e", { ...scope, steps }, null)).toEqual([
    { key: "open", viewerId: null, value: false },
    { key: "points", viewerId: "42", value: 3 },
    { key: "open", viewerId: null },
  ]);
});
