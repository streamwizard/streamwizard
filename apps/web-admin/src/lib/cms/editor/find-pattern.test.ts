import { expect, test } from "bun:test";
import { findPattern } from "./find-pattern";

const found = (text: string, find: string, matchCase = false) => text.match(findPattern(find, matchCase)!) ?? [];

test("a quote finds the curly and the straight one, whichever is typed", () => {
  const text = "Don’t. Don't. “Hi” and \"Hi\".";
  for (const find of ["don't", "don’t"]) expect(found(text, find)).toEqual(["Don’t", "Don't"]);
  for (const find of ['"hi"', "“hi”"]) expect(found(text, find)).toEqual(["“Hi”", '"Hi"']);
  expect(found(text, "don't", true)).toEqual([]);
});

test("everything else is looked for as it is typed", () => {
  expect(found("a.b axb [x] $1", "a.b")).toEqual(["a.b"]);
  expect(found("a.b axb [x] $1", "[x] $")).toEqual(["[x] $"]);
  expect(findPattern("", false)).toBeNull();
});
