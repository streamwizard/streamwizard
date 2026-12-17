import { describe, expect, test } from "bun:test";
import type { ConditionLeaf } from "@repo/workflows/conditions/evaluate";
import { fromGroups, toGroups } from "./condition-groups";

const a: ConditionLeaf = { field: "event.from.login", op: "eq", value: "jochemwhite" };
const b: ConditionLeaf = { field: "event.tier", op: "eq", value: "3" };
const c: ConditionLeaf = { field: "event.count", op: "gte", value: 50 };

describe("condition groups", () => {
  test("old flat shapes read as groups", () => {
    expect(toGroups(undefined)).toEqual([[]]);
    expect(toGroups(a)).toEqual([[a]]);
    expect(toGroups({ all: [a, b] })).toEqual([[a, b]]);
    // "Any of these" was one check per group.
    expect(toGroups({ any: [a, b] })).toEqual([[a], [b]]);
  });

  test("AND groups joined by OR round-trip", () => {
    const groups = [[a, b], [c]];
    expect(fromGroups(groups)).toEqual({ any: [{ all: [a, b] }, { all: [c] }] });
    expect(toGroups(fromGroups(groups))).toEqual(groups);
    expect(fromGroups([[a]])).toEqual({ all: [a] });
  });

  test("deeper nesting isn't shown", () => {
    expect(toGroups({ not: a })).toBeNull();
    expect(toGroups({ any: [{ any: [a] }] })).toBeNull();
  });
});
