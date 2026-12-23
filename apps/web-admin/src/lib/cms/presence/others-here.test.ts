import { describe, expect, test } from "bun:test";
import { describeOthers, readOthers } from "./others-here";

const ME = "aaaaaaaa-0000-4000-8000-000000000001";
const ALEX = "aaaaaaaa-0000-4000-8000-000000000002";
const SAM = "aaaaaaaa-0000-4000-8000-000000000003";

describe("readOthers", () => {
  test("my own other tabs aren't other people, and two tabs of someone else are one", () => {
    const state = {
      [ME]: [{ editing: true }, { editing: false }],
      [ALEX]: [{ editing: false }, { editing: true }],
      [SAM]: [{ editing: false }],
    };
    expect(readOthers(state, ME)).toEqual([
      { id: ALEX, editing: true },
      { id: SAM, editing: false },
    ]);
  });

  test("what doesn't look like presence is left out, and extra fields don't come along", () => {
    const state = {
      "not-an-account": [{ editing: true }],
      __proto__: [{ editing: true }],
      [ALEX]: [null, "editing", { editing: "yes" }, { editing: false, name: "Someone else", presence_ref: "x" }],
      [SAM]: [{ typing: true }],
    } as Record<string, unknown[]>;
    expect(readOthers(state, ME)).toEqual([{ id: ALEX, editing: false }]);
  });

  test("a channel with far too many people in it is cut off", () => {
    const state = Object.fromEntries(
      Array.from({ length: 500 }, (_, index) => [`aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`, [{ editing: false }]]),
    );
    expect(readOthers(state, "me")).toHaveLength(50);
  });
});

test("describeOthers names who is editing, and otherwise who has it open", () => {
  const person = (name: string, editing: boolean) => ({ name, editing });
  expect(describeOthers([person("Alex", false)])).toBe("Alex has this open");
  expect(describeOthers([person("Alex", true)])).toBe("Alex is editing");
  expect(describeOthers([person("Alex", false), person("Sam", false)])).toBe("Alex and Sam have this open");
  expect(describeOthers([person("Alex", false), person("Sam", true)])).toBe("Sam is editing");
  expect(describeOthers([person("Alex", true), person("Sam", true)])).toBe("Alex and Sam are editing");
  expect(describeOthers(["Alex", "Sam", "Kim"].map((name) => person(name, true)))).toBe("Alex and 2 others are editing");
});
