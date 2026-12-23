import { describe, expect, test } from "bun:test";
import { stepNamedPersonId } from "./text";

describe("stepNamedPersonId", () => {
  const token = '{{ event.from.name | "someone" }}';

  test("finds the account next to a name, also when the name has a fallback", () => {
    const scope = { event: { from: { id: "42", name: "雷达" } } };
    expect(stepNamedPersonId("{{ event.from.name }}", scope)).toBe("42");
    expect(stepNamedPersonId(token, scope)).toBe("42");
  });

  test("nobody there: the text decides", () => {
    expect(stepNamedPersonId(token, { event: { from: null } })).toBeNull();
    expect(stepNamedPersonId("somebody", { event: {} })).toBeNull();
  });
});
