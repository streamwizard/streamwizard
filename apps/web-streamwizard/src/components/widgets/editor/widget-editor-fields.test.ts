import { describe, expect, test } from "bun:test";
import { parseWidgetFields, readWidgetFields } from "./widget-editor-fields";

const problem = (fields: unknown) => parseWidgetFields(JSON.stringify(fields)).problem;

describe("parseWidgetFields", () => {
  test("keeps unknown types and extra keys", () => {
    const fields = { a: { type: "my-own", label: "A", note: "x" }, b: { type: "slider", min: 0, max: 5, value: 2 } };
    expect(parseWidgetFields(JSON.stringify(fields))).toEqual({ fields, problem: null });
  });

  test("turns { value: label } options into an array, in groups too", () => {
    const dropdown = { type: "dropdown", options: { left: "Left", right: "Right" } };
    const canonical = {
      type: "dropdown",
      options: [
        { value: "left", label: "Left" },
        { value: "right", label: "Right" },
      ],
    };
    expect(parseWidgetFields(JSON.stringify({ side: dropdown, g: { type: "group", fields: { side: dropdown } } })).fields).toEqual({
      side: canonical,
      g: { type: "group", fields: { side: canonical } },
    });
  });

  test.each([
    ["an array", [{ value: "", label: "None" }]],
    ["the shorthand", { "": "None" }],
    ["an array with something else in it", [null]],
    ["text", "left"],
  ])("a dropdown option without a value is a problem (%s)", (_shape, options) => {
    expect(problem({ side: { type: "dropdown", options } })).toStartWith('Field "side": Give every dropdown option a value');
  });

  test("names the field inside a group", () => {
    const side = { type: "dropdown", options: [{ value: "", label: "None" }] };
    expect(problem({ layout: { type: "group", fields: { side } } })).toStartWith('Field "side": ');
  });

  test.each([
    ["not an object", { a: null }],
    ["a label that isn't text", { a: { type: "text", label: { en: "A" } } }],
    ["a group without a fields object", { a: { type: "group", fields: "b" } }],
  ])("a definition that can't be drawn is a problem: %s", (_why, fields) => {
    expect(problem(fields)).toStartWith('Field "a": ');
  });

  test("text that isn't JSON, or isn't an object, is a problem", () => {
    expect(parseWidgetFields('{ "a": ').problem).toContain("valid JSON");
    expect(problem([])).toContain("Write the fields as an object");
  });
});

describe("readWidgetFields", () => {
  test("a stored field that can't be drawn is left out and the rest stays", () => {
    const text = { type: "text", label: "Title" };
    const bad = { type: "dropdown", options: [{ value: "", label: "None" }] };
    expect(readWidgetFields({ text, bad, g: { type: "group", label: "G", fields: { text, bad } } })).toEqual({
      text,
      g: { type: "group", label: "G", fields: { text } },
    });
  });

  test.each([[null], [undefined], [[]], ["x"]])("a value that isn't an object has no fields (%p)", (raw) => {
    expect(readWidgetFields(raw)).toEqual({});
  });
});
