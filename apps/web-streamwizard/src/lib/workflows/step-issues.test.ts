import { expect, test } from "bun:test";
import { stepIssues } from "./step-issues";

test("groups problems per step, without the step's own name in front", () => {
  const issues = stepIssues([
    { code: "invalid_config", message: '"Warn a chatter": Fill in "Reason".', nodeId: "a", field: "reason" },
    { code: "unreachable", message: "This step isn't connected.", nodeId: "a" },
    { code: "trigger_count", message: "Pick what starts this workflow." },
  ]);
  expect([...issues]).toEqual([["a", [{ message: 'Fill in "Reason".', field: "reason" }, { message: "This step isn't connected." }]]]);
});
