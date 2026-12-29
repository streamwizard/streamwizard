import { expect, test } from "bun:test";
import { startersLeft } from "./starters";

const slugs = (channel: string[], viewer: string[]) => startersLeft({ channel: new Set(channel), viewer: new Set(viewer) }).map((s) => s.slug);

test("offers a ready-made one until its value is there", () => {
  expect(slugs([], [])).toEqual(["death-counter", "check-in"]);
  expect(slugs(["deaths"], [])).toEqual(["check-in"]);
  // A channel value with the name of the viewer one is something else.
  expect(slugs(["visits"], [])).toEqual(["death-counter", "check-in"]);
  expect(slugs(["deaths"], ["visits"])).toEqual([]);
});
