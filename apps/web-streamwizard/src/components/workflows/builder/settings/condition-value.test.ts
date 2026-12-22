import { describe, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { validateDefinition } from "@repo/workflows/definition/validate";
import { parseValue, showValue } from "./condition-value";

describe("a check's value box", () => {
  test("a cleared number stays empty and the step asks for it; 0 is a number like any other", () => {
    const issuesFor = (raw: string) => {
      const when = { all: [{ field: "event.viewers", op: "gte", value: parseValue(raw, "gte", "number") }] };
      const { definition } = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "flow.condition", { when });
      return validateDefinition(definition, { maxSteps: 20 }).issues.map((issue) => issue.code);
    };
    expect(showValue(parseValue("", "gte", "number"))).toBe("");
    expect(issuesFor("")).toEqual(["unfinished_check"]);
    expect(parseValue("0", "gte", "number")).toBe(0);
    expect(issuesFor("0")).toEqual([]);
  });

  test("text, lists and yes or no are stored as what they are", () => {
    expect(parseValue("hi", "eq", "string")).toBe("hi");
    expect(parseValue("a, b,", "in", "string")).toEqual(["a", "b"]);
    expect(parseValue("true", "eq", "boolean")).toBe(true);
    expect(parseValue("hi", "exists", "string")).toBeUndefined();
    expect(showValue(["a", "b"])).toBe("a, b");
  });
});
