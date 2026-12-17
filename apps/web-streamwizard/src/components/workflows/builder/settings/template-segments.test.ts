import { describe, expect, test } from "bun:test";
import { joinTemplate, parseTemplate, singleValuePath, valueToken } from "./template-segments";

describe("template segments", () => {
  test("splits text and values", () => {
    expect(parseTemplate("Thanks {{ event.from.name }} for {{event.viewers}}!")).toEqual([
      { type: "text", text: "Thanks " },
      { type: "value", raw: "{{ event.from.name }}", path: "event.from.name" },
      { type: "text", text: " for " },
      { type: "value", raw: "{{event.viewers}}", path: "event.viewers" },
      { type: "text", text: "!" },
    ]);
  });

  test("joining gives back the exact string, filters and odd spacing included", () => {
    for (const value of [
      "",
      "plain text",
      '{{ event.from.name | "friend" }}',
      "a{{x}}b\n{{  y.z  }}",
      "{{ not closed",
    ]) {
      expect(joinTemplate(parseTemplate(value))).toBe(value);
    }
  });

  test("a lone value", () => {
    expect(singleValuePath(valueToken("event.from.id"))).toBe("event.from.id");
    expect(singleValuePath(" {{ event.from.id }} ")).toBe("event.from.id");
    expect(singleValuePath("hi {{ event.from.id }}")).toBeNull();
    expect(singleValuePath("")).toBeNull();
  });
});
