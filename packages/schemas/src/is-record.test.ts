import { expect, test } from "bun:test";
import { isRecord } from "./is-record";

test("only a JSON object is a record", () => {
  expect([{}, { a: 1 }].map(isRecord)).toEqual([true, true]);
  expect([null, undefined, [], [{}], "text", 1, true].some(isRecord)).toBe(false);
});
