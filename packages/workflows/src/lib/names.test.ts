import { expect, test } from "bun:test";
import { nameList } from "./names";

test("names read like a sentence, and the ones that don't fit are counted", () => {
  expect([[], ["Anna"], ["Anna", "Ben"], ["Anna", "Ben", "Chris"]].map((names) => nameList(names))).toEqual(["", "Anna", "Anna and Ben", "Anna, Ben and Chris"]);
  const many = Array.from({ length: 50 }, (_, n) => `viewer_number_${n}`);
  expect(nameList(many, 60)).toBe("viewer_number_0, viewer_number_1 and 48 more");
  expect(nameList(["x".repeat(80), "y"], 60)).toBe("2 people");
});
