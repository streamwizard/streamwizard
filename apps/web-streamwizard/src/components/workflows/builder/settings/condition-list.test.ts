import { describe, expect, test } from "bun:test";
import type { ConditionLeaf } from "@repo/workflows/conditions/evaluate";
import { listText, parseList } from "./condition-list";

/** Types into an "is one of" box key by key, each key landing at the end of what the box shows. */
function typeInto(keys: string): { shown: string; stored: ConditionLeaf["value"] } {
  let stored: ConditionLeaf["value"] = [];
  let shown = listText(null, stored, "string");
  for (const key of keys) {
    const draft = shown + key;
    stored = parseList(draft, "string");
    shown = listText(draft, stored, "string");
  }
  return { shown, stored };
}

describe("typing a list of values", () => {
  test("a comma and a space stay while typing, and the values are split", () => {
    expect(typeInto("ann, bob")).toEqual({ shown: "ann, bob", stored: ["ann", "bob"] });
    expect(typeInto("ann,")).toEqual({ shown: "ann,", stored: ["ann"] });
    expect(typeInto("two words, x ")).toEqual({ shown: "two words, x ", stored: ["two words", "x"] });
  });

  test("a list changed from outside shows instead of the typed text", () => {
    expect(listText("ann, bob, ", ["ann"], "string")).toBe("ann");
    expect(listText("ann, ", ["zoe", "kim"], "string")).toBe("zoe, kim");
    expect(listText("ann", undefined, "string")).toBe("");
  });

  test("nothing typed yet shows the stored list", () => {
    expect(listText(null, ["ann", "bob"], "string")).toBe("ann, bob");
    expect(listText(null, "ann", "string")).toBe("ann");
  });

  test("numbers are read as numbers", () => {
    expect(parseList("1, x, 2.5", "number")).toEqual([1, 2.5]);
    expect(listText("1, 2,", [1, 2], "number")).toBe("1, 2,");
  });
});
