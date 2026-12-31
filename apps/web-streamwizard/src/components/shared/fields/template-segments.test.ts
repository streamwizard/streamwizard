import { describe, expect, test } from "bun:test";
import { resolveTemplate, templatePaths } from "@repo/workflows/variables/resolve";
import { cleanFallback, hasValueThatCanBeEmpty, joinTemplate, parseTemplate, singleValuePath, valueToken } from "./template-segments";

describe("template segments", () => {
  test("splits text and values", () => {
    expect(parseTemplate("Thanks {{ event.from.name }} for {{event.viewers}}!")).toEqual([
      { type: "text", text: "Thanks " },
      { type: "value", raw: "{{ event.from.name }}", path: "event.from.name", fallback: "" },
      { type: "text", text: " for " },
      { type: "value", raw: "{{event.viewers}}", path: "event.viewers", fallback: "" },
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
      "{{ event.from.name | friend }}",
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

  test("what to say when a value is empty is stored the way the engine reads it", () => {
    expect(valueToken("event.gifter.name", " someone ")).toBe('{{ event.gifter.name | "someone" }}');
    expect(valueToken("event.gifter.name", "  ")).toBe("{{ event.gifter.name }}");
    const typed = 'the "best" {fan}';
    const token = valueToken("event.gifter.name", typed);
    expect(parseTemplate(token)).toEqual([{ type: "value", raw: token, path: "event.gifter.name", fallback: "the 'best' fan" }]);
    expect(resolveTemplate(`Thanks ${token}!`, { event: { gifter: null } })).toBe("Thanks the 'best' fan!");
    expect(cleanFallback("x".repeat(200))).toHaveLength(100);
  });

  test("only what the engine fills in shows as a value", () => {
    const values: [text: string, isValue: boolean][] = [
      ["{{ event.name }}", true],
      ["{{event.name}}", true],
      ['{{ event.name | "friend" }}', true],
      ['{{ event.name | "" }}', true],
      ["{{ event.name | friend }}", false],
      ["{{ event.name | }}", false],
      [`{{ event.name | "${"x".repeat(101)}" }}`, false],
    ];
    for (const [text, isValue] of values) {
      expect([text, parseTemplate(text).some(({ type }) => type === "value")]).toEqual([text, isValue]);
      expect([text, templatePaths(text)]).toEqual([text, isValue ? ["event.name"] : []]);
      if (!isValue) expect(resolveTemplate(text, { event: { name: "Alex" } })).toBe(text);
    }
  });

  test("the date and the time are never empty", () => {
    expect(hasValueThatCanBeEmpty("It's {{ global.time }}")).toBe(false);
    expect(hasValueThatCanBeEmpty("It's {{ global.time }}, {{ event.from.name }}")).toBe(true);
  });
});
