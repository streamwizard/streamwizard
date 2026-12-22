import { expect, test } from "bun:test";
import { changedField } from "./changed-field";

test("names the setting that changed", () => {
  expect(changedField({ message: "a", count: 1 }, { message: "ab", count: 1 })).toBe("message");
  expect(changedField({}, { message: "a" })).toBe("message");
  expect(changedField({ message: "a" }, {})).toBe("message");
  expect(changedField({ days: [1], time: "20:00" }, { days: [1, 2], time: "21:00" })).toBe("days,time");
});

test("inside a group it names the one text, from its first letter on", () => {
  expect(changedField({}, { embed: { title: "H" } })).toBe("embed.title");
  expect(changedField({ embed: { title: "H", text: "" } }, { embed: { title: "Hi", text: "" } })).toBe("embed.title");
  expect(changedField({ paths: [{ name: "A" }, { name: "B" }] }, { paths: [{ name: "A" }, { name: "Bo" }] })).toBe("paths.1.name");
});

test("the same settings in a new object are no change", () => {
  expect(changedField({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBeNull();
  expect(changedField({ a: undefined }, {})).toBeNull();
  expect(changedField(undefined, {})).toBeNull();
  expect(changedField({ a: null }, { a: "x" })).toBe("a");
});
