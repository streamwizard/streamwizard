import { expect, test } from "bun:test";
import { quoteNames, workflowsUsing } from "./workflow-uses";

test("names each workflow that uses one of the elements once", () => {
  const uses = [
    { itemId: "a", workflowName: "Raid hype" },
    { itemId: "b", workflowName: "Raid hype" },
    { itemId: "c", workflowName: "Lurk" },
  ];
  expect(workflowsUsing(uses, new Set(["a", "b"]))).toEqual(["Raid hype"]);
  expect(workflowsUsing(uses, new Set(["x"]))).toEqual([]);
});

test("a long list is cut short", () => {
  expect(quoteNames(["A"])).toBe('"A"');
  expect(quoteNames(["A", "B"])).toBe('"A" and "B"');
  expect(quoteNames(["A", "B", "C"])).toBe('"A", "B" and "C"');
  expect(quoteNames(["A", "B", "C", "D"])).toBe('"A", "B" and 2 more');
});
