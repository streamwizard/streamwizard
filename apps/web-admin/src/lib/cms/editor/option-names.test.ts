import { expect, test } from "bun:test";
import { optionNames, withNewTags } from "./option-names";

const tags = [{ id: "b", label: "Bitrate" }];

test("a tag someone else made joins the list, in its place", () => {
  expect(withNewTags(tags, { names: { tag: { b: "Bitrate", a: "Audio" } } })).toEqual([{ id: "a", label: "Audio" }, ...tags]);
  expect(withNewTags(tags, { names: { tag: { b: "Bitrate" } } })).toBe(tags);
  expect(withNewTags(tags, { names: {} })).toBe(tags);
});

test("the editor's lists give a comparison its names", () => {
  const names = optionNames({ authors: [{ id: "1", label: "Alex" }], categories: [], tags, related: [] });
  expect(names).toEqual({ author: { "1": "Alex" }, category: {}, tag: { b: "Bitrate" }, post: {} });
});
