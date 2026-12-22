import { describe, expect, test } from "bun:test";
import type { ConditionLeaf } from "@repo/workflows/conditions/evaluate";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { pickableVariables } from "@repo/workflows/definition/variables";
import { fromGroups, toGroups, valuesToCheck } from "./condition-groups";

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

test("a new check starts on a value from before its step, not on one from a step after it", () => {
  // Going offline gives no values of its own, so the first one in the workflow is the look-up's.
  const check = insertStep(definitionWithTrigger("twitch.stream_offline"), { from: "trigger", kind: "next" }, "flow.condition");
  const after = insertStep(check.definition, { from: check.nodeId, kind: "yes" }, "twitch.stream_now");
  expect(pickableVariables(valuesToCheck(after.definition, null))[0]?.nodeId).toBe(after.nodeId);
  expect(pickableVariables(valuesToCheck(after.definition, check.nodeId))[0]?.path.startsWith("global.")).toBe(true);
});
