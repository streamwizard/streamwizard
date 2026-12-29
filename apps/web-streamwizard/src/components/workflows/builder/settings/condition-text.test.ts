import { describe, expect, test } from "bun:test";
import type { WorkflowVariable } from "@repo/workflows/definition/variables";
import { conditionText } from "./condition-text";

const variables = [
  { path: "event.viewers", label: "Viewer count", type: "number" },
  { path: "event.text", label: "Message", type: "string" },
  { path: "event.first", label: "First message", type: "boolean" },
  { path: "event.tier", label: "Sub tier", type: "string", options: [{ value: "", label: "Not subscribed" }, { value: "1000", label: "Tier 1" }, { value: "2000", label: "Tier 2" }] },
  { path: "event.member.roles", label: "Roles", type: "string", format: "roles" },
  { path: "global.time", label: "Time", type: "string", format: "time" },
] as WorkflowVariable[];

/** The sentence with each value as [its path]. */
const read = (condition: unknown) =>
  conditionText(condition, variables)
    ?.map((s) => (s.type === "text" ? s.text : `[${s.path}]`))
    .join("") ?? null;

describe("a condition on its card", () => {
  test("one check reads like the panel", () => {
    expect(read({ all: [{ field: "event.viewers", op: "gt", value: 50 }] })).toBe("[event.viewers] is more than 50");
    expect(read({ field: "event.text", op: "exists" })).toBe("[event.text] has a value");
    expect(read({ field: "event.text", op: "in", value: ["a", "b"] })).toBe("[event.text] is one of a, b");
  });

  test("choices, yes or no and times use their own words", () => {
    expect(read({ field: "event.tier", op: "in", value: ["1000", "2000"] })).toBe("[event.tier] is one of Tier 1, Tier 2");
    expect(read({ field: "event.tier", op: "eq", value: "" })).toBe("[event.tier] is Not subscribed");
    expect(read({ field: "event.first", op: "eq", value: false })).toBe("[event.first] is No");
    expect(read({ field: "global.time", op: "gte", value: "20:00" })).toBe("[global.time] is at or after 20:00");
  });

  test("a role isn't shown by its id", () => {
    expect(read({ field: "event.member.roles", op: "not_contains", value: "100000000000000201" })).toBe("[event.member.roles] doesn't have the role you picked");
    expect(read({ field: "event.member.roles", op: "contains", value: "" })).toBe("[event.member.roles] has the role …");
  });

  test("and inside a group, or between groups", () => {
    const viewers = { field: "event.viewers", op: "gt", value: 50 };
    const text = { field: "event.text", op: "contains", value: "hi" };
    expect(read({ any: [{ all: [viewers, text] }, { all: [text] }] })).toBe(
      "[event.viewers] is more than 50 and [event.text] contains hi, or [event.text] contains hi",
    );
  });

  test("a check that isn't filled in yet shows where the value goes", () => {
    expect(read({ all: [{ field: "event.viewers", op: "gt" }] })).toBe("[event.viewers] is more than …");
    expect(read({ all: [{ field: "event.text", op: "contains", value: "" }] })).toBe("[event.text] contains …");
  });

  test("a value typed with braces stays text", () => {
    expect(read({ field: "event.text", op: "eq", value: "{{ event.viewers }}" })).toBe("[event.text] is {{ event.viewers }}");
  });

  test("nothing to say without checks, or for deeper nesting", () => {
    expect(read(undefined)).toBeNull();
    expect(read({ all: [] })).toBeNull();
    expect(read({ not: { field: "event.text", op: "exists" } })).toBeNull();
  });
});
