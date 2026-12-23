import { expect, test } from "bun:test";
import { countNewEntries } from "./count-new-entries";

const CHAT_LIMIT = 300;
/** The list after `count` messages, capped like the deck's chat room. */
const afterMessages = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `m${i + 1}` })).slice(-CHAT_LIMIT);

test("counts every message past the limit, where the length no longer changes", () => {
  let lastShownId: string | undefined;
  for (let count = 1; count <= 330; count++) {
    const entries = afterMessages(count);
    expect(countNewEntries(entries, lastShownId)).toBe(1);
    lastShownId = entries.at(-1)?.id;
  }
});

test("counts what a reader who scrolled up missed", () => {
  expect(countNewEntries(afterMessages(405), "m400")).toBe(5);
  // More came in than the list holds: every row in it is new.
  expect(countNewEntries(afterMessages(900), "m400")).toBe(CHAT_LIMIT);
});

test("a deleted message or the echo of a sent one is not new", () => {
  expect(countNewEntries(afterMessages(400), "m400")).toBe(0);
  expect(countNewEntries([], undefined)).toBe(0);
});
